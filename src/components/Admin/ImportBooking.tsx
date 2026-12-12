import { useState, useEffect } from 'react';
import { db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { 
  collection, addDoc, query, where, getDocs, serverTimestamp 
} from 'firebase/firestore';
import { Tour, Booking } from '../../types';
import * as Icons from 'lucide-react';
import { cn, formatPrice } from '../../lib/utils';
import { extractBookingFromEmail, ExtractedBooking } from '../../services/geminiService';
import { issueRfidAndSyncBookingToLedger } from '../../plugins/PluginContext';
import EntitySearchCombobox from './EntitySearchCombobox';
import { useEntityDirectory } from '../../lib/useEntityDirectory';

interface ImportBookingProps {
  onSuccess?: () => void;
  commSettings?: any;
}

export default function ImportBooking({ onSuccess, commSettings }: ImportBookingProps) {
  const [activeTab, setActiveTab] = useState<'ai' | 'manual'>('ai');
  const [emailText, setEmailText] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  const [tours, setTours] = useState<Tour[]>([]);
  const [loadingTours, setLoadingTours] = useState(true);
  
  // Form State
  const [formData, setFormData] = useState<Partial<ExtractedBooking>>({
    customerName: '',
    customerEmail: '',
    customerPhone: '',
    tourTitle: '',
    date: '',
    adults: 1,
    children: 0,
    totalAmount: 0,
    currency: 'USD',
    source: 'Agent - Phone'
  });

  const [selectedTourId, setSelectedTourId] = useState('');
  const [addOnsText, setAddOnsText] = useState('');
  const { customerOptions } = useEntityDirectory({ customers: true });

  useEffect(() => {
    async function fetchTours() {
      try {
        const q = query(collection(db, 'tours'), where('status', '==', 'active'));
        const snap = await getDocs(q);
        setTours(snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Tour)));
      } catch (err) {
        console.error("Error fetching tours:", err);
      } finally {
        setLoadingTours(false);
      }
    }
    fetchTours();
  }, []);

  const handleExtract = async () => {
    if (!emailText.trim()) return;
    setIsExtracting(true);
    try {
      const extracted = await extractBookingFromEmail(emailText, commSettings?.geminiApiKey);
      setFormData(extracted);
      
      // Try to auto-match tour
      const matchedTour = tours.find(t => 
        t.title.toLowerCase().includes(extracted.tourTitle.toLowerCase()) ||
        extracted.tourTitle.toLowerCase().includes(t.title.toLowerCase())
      );
      if (matchedTour) {
        setSelectedTourId(matchedTour.id);
      }
      
      setActiveTab('manual');
    } catch (error: any) {
      alert("AI Extraction failed: " + error.message);
    } finally {
      setIsExtracting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.customerName || !formData.date || !selectedTourId) {
      alert("Please fill all required fields and select a tour.");
      return;
    }

    const selectedTour = tours.find(t => t.id === selectedTourId);
    if (!selectedTour) return;

    // Check for duplicates
    try {
      const bookingsRef = collection(db, 'bookings');
      
      // 1. Check by Reference ID
      if (formData.bookingReference) {
        const qRef = query(bookingsRef, where('paymentId', '==', formData.bookingReference));
        const snapRef = await getDocs(qRef);
        if (!snapRef.empty) {
          const confirm = window.confirm(`A booking with Reference ID "${formData.bookingReference}" already exists. Are you sure you want to add it again?`);
          if (!confirm) return;
        }
      }

      // 2. Check by Name + Date + Pax (Fuzzy check for same person same day)
      const qPax = query(
        bookingsRef, 
        where('customerData.fullName', '==', formData.customerName),
        where('date', '==', formData.date)
      );
      const snapPax = await getDocs(qPax);
      const isDuplicatePax = snapPax.docs.some(doc => {
        const d = doc.data() as Booking;
        return d.participants.adults === formData.adults && d.participants.children === formData.children;
      });

      if (isDuplicatePax) {
        const confirm = window.confirm(`A booking for "${formData.customerName}" on ${formData.date} with the same number of participants already exists. Are you sure you want to add it again?`);
        if (!confirm) return;
      }

      const bookingData: Omit<Booking, 'id'> = {
        tourId: selectedTourId,
        tourTitle: selectedTour.title,
        userId: 'admin-manual', // Manual bookings made by admin
        customerData: {
          fullName: formData.customerName || '',
          email: formData.customerEmail || '',
          phone: formData.customerPhone || '',
          specialRequirements: formData.specialRequirements || ''
        },
        date: formData.date || '',
        participants: {
          adults: formData.adults || 1,
          children: formData.children || 0
        },
        packageName: formData.packageName || selectedTour.packages[0]?.name || 'Standard',
        selectedAddOns: addOnsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((name, idx) => ({
            id: `addon-${idx}`,
            name,
            price: 0,
            quantity: 1,
          })),
        totalAmount: formData.totalAmount || 0,
        status: 'confirmed',
        paymentMethod: formData.source || 'Outside System',
        paymentStatus: 'paid',
        paymentId: formData.bookingReference || `EXT-${Date.now()}`,
        bookingSource: formData.source || 'Agent - Phone',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };

      const docRef = await addDoc(collection(db, 'bookings'), bookingData);
      const issued = await issueRfidAndSyncBookingToLedger(
        { id: docRef.id, ...bookingData },
        {
          extraItems: formData.specialRequirements
            ? [formData.specialRequirements]
            : undefined,
        }
      );
      alert(
        `Booking saved! Issued RFID Wristband ${issued.rfidUid} (Customer ID: ${issued.customerId}) with ${issued.entitlements.length} mapped activities/add-ons & synced revenue to Accounting.`
      );
      if (onSuccess) onSuccess();
      
      // Reset
      setFormData({
        customerName: '',
        customerEmail: '',
        customerPhone: '',
        tourTitle: '',
        date: '',
        adults: 1,
        children: 0,
        totalAmount: 0,
        currency: 'USD',
        source: 'Manual'
      });
      setSelectedTourId('');
      setEmailText('');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'bookings');
    }
  };

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-bold text-slate-900 tracking-tight">External Booking Importer</h2>
        <p className="text-sm text-slate-500">Add bookings from Klook, Viator, or manual sources to centralize departures and RFID issuance.</p>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="flex border-b border-slate-200 p-1.5 bg-slate-50 gap-1.5">
          <button
            onClick={() => setActiveTab('ai')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer",
              activeTab === 'ai' ? "bg-primary text-white shadow-2xs" : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Icons.Bot className="h-4 w-4" /> AI Email Extractor
          </button>
          <button
            onClick={() => setActiveTab('manual')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer",
              activeTab === 'manual' ? "bg-primary text-white shadow-2xs" : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Icons.Edit2 className="h-4 w-4" /> Manual Entry
          </button>
        </div>

        <div className="p-6">
          {activeTab === 'ai' ? (
            <div className="space-y-5">
              <div className="p-4 bg-brand-soft rounded-xl border border-brand-border flex items-start gap-3.5">
                <div className="h-9 w-9 bg-primary text-white rounded-lg flex items-center justify-center shrink-0">
                  <Icons.Sparkles className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">Smart Email Extraction</h4>
                  <p className="text-xs text-slate-600 mt-0.5">Paste the confirmation email text from Klook, Viator, or GetYourGuide below to auto-populate the booking form.</p>
                </div>
              </div>

              <div className="space-y-4">
                <textarea
                  value={emailText}
                  onChange={(e) => setEmailText(e.target.value)}
                  placeholder="Paste email content here..."
                  className="w-full h-56 p-4 rounded-xl border border-slate-200 bg-slate-50 focus:border-primary focus:bg-white focus:outline-none transition-colors text-sm leading-relaxed"
                />
                <button
                  onClick={handleExtract}
                  disabled={isExtracting || !emailText.trim()}
                  className="w-full bg-primary hover:bg-primary-hover text-white py-3 rounded-lg font-semibold text-xs transition-colors disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isExtracting ? (
                    <>
                      <Icons.Loader2 className="h-4 w-4 animate-spin" />
                      Analyzing Email...
                    </>
                  ) : (
                    <>
                      <Icons.Bot className="h-4 w-4" />
                      Extract Booking Details
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-10">
              {/* Form Sections */}
              <div className="grid md:grid-cols-2 gap-8">
                {/* Customer Info */}
                <div className="space-y-6">
                  <div className="flex items-center gap-2 mb-2">
                    <Icons.User className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-black text-gray-900 uppercase tracking-widest">Customer Details</h3>
                  </div>

                  {customerOptions.length > 0 && (
                    <div>
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-1.5">
                        Load Existing Customer (Optional)
                      </label>
                      <EntitySearchCombobox
                        size="sm"
                        placeholder="Search existing customer by name, phone, email, or CUS-ID..."
                        options={customerOptions}
                        onSelect={(opt) => {
                          if (!opt?.data) return;
                          const c = opt.data;
                          setFormData((prev) => ({
                            ...prev,
                            customerName: c.fullName || prev.customerName,
                            customerEmail: c.email || prev.customerEmail,
                            customerPhone: c.phone || prev.customerPhone,
                          }));
                        }}
                      />
                    </div>
                  )}

                  <div className="space-y-4">
                    <div>
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Full Name *</label>
                      <input
                        required
                        value={formData.customerName}
                        onChange={e => setFormData({ ...formData, customerName: e.target.value })}
                        className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Email Address</label>
                      <input
                        type="email"
                        value={formData.customerEmail}
                        onChange={e => setFormData({ ...formData, customerEmail: e.target.value })}
                        className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Phone / WhatsApp</label>
                      <input
                        value={formData.customerPhone}
                        onChange={e => setFormData({ ...formData, customerPhone: e.target.value })}
                        className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                        placeholder="+62..."
                      />
                    </div>
                  </div>
                </div>

                {/* Tour Info */}
                <div className="space-y-6">
                  <div className="flex items-center gap-2 mb-2">
                    <Icons.Compass className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-black text-gray-900 uppercase tracking-widest">Booking Logic</h3>
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Select Tour *</label>
                      <EntitySearchCombobox
                        size="md"
                        clearable={false}
                        value={selectedTourId}
                        placeholder="Search existing active tour..."
                        emptyLabel="No matching tours found"
                        options={tours.map((t) => ({
                          id: t.id,
                          label: t.title,
                          category: t.supplierName || 'Tour',
                          sublabel: [t.location, t.duration].filter(Boolean).join(' · ') || undefined,
                          keywords: `${t.title} ${t.location || ''} ${t.supplierName || ''}`,
                        }))}
                        onSelect={(opt) => setSelectedTourId(opt?.id || '')}
                      />
                      {formData.tourTitle && !selectedTourId && (
                        <p className="text-[11px] text-red-600 font-semibold mt-1">AI found: "{formData.tourTitle}". Please map it to a tour.</p>
                      )}
                    </div>
                    
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Booking Date *</label>
                        <input
                          type="date"
                          required
                          value={formData.date}
                          onChange={e => setFormData({ ...formData, date: e.target.value })}
                          className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Source *</label>
                        <select
                          required
                          value={formData.source}
                          onChange={e => setFormData({ ...formData, source: e.target.value })}
                          className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                        >
                          <option value="Direct Website">Direct Website Booking</option>
                          <option value="OTA - Viator">OTA — Viator</option>
                          <option value="OTA - GetYourGuide">OTA — GetYourGuide</option>
                          <option value="OTA - Klook">OTA — Klook</option>
                          <option value="OTA - Airbnb">OTA — Airbnb Experiences</option>
                          <option value="Agent - Phone">Agent Booking — Phone</option>
                          <option value="Agent - Email">Agent Booking — Email</option>
                          <option value="Agent - Walk-In">Agent Booking — Direct Walk-In</option>
                          <option value="Walk-In / Offline">Walk-In / Offline POS</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Finance & Pax */}
                <div className="p-6 bg-gray-50 rounded-[24px] space-y-6">
                   <div className="grid grid-cols-2 gap-6">
                      <div>
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-1">Adults</label>
                        <input
                          type="number"
                          min="1"
                          value={formData.adults}
                          onChange={e => setFormData({ ...formData, adults: Number(e.target.value) })}
                          className="w-full p-3 rounded-xl border border-gray-100 bg-white focus:border-primary focus:outline-none transition-all font-black text-center"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-1">Children</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.children}
                          onChange={e => setFormData({ ...formData, children: Number(e.target.value) })}
                          className="w-full p-3 rounded-xl border border-gray-100 bg-white focus:border-primary focus:outline-none transition-all font-black text-center"
                        />
                      </div>
                   </div>
                   
                   <div className="pt-4 border-t border-gray-200">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Total Paid (for record)</label>
                      <div className="relative">
                        <Icons.DollarSign className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                        <input
                          type="number"
                          step="0.01"
                          value={formData.totalAmount}
                          onChange={e => setFormData({ ...formData, totalAmount: Number(e.target.value) })}
                          className="w-full pl-10 pr-4 py-4 rounded-xl border border-gray-100 bg-white focus:border-primary focus:outline-none transition-all font-black"
                        />
                      </div>
                   </div>
                </div>

                {/* Additional */}
                <div className="space-y-4">
                  <div>
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">External Reference #</label>
                    <input
                      value={formData.bookingReference}
                      onChange={e => setFormData({ ...formData, bookingReference: e.target.value })}
                      placeholder="e.g. Klook ID, Viator ID"
                      className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Add-Ons & Extras (Mapped to RFID Wristband)</label>
                    <input
                      value={addOnsText}
                      onChange={e => setAddOnsText(e.target.value)}
                      placeholder="e.g. 4K GoPro Helmet Mount, Private Hotel Transfer, Drone Video"
                      className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-bold text-sm"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block mb-2">Special Notes / Extras</label>
                    <textarea
                      rows={2}
                      value={formData.specialRequirements}
                      onChange={e => setFormData({ ...formData, specialRequirements: e.target.value })}
                      className="w-full p-4 rounded-xl border border-gray-100 bg-gray-50/50 focus:bg-white focus:border-primary focus:outline-none transition-all font-medium text-sm"
                      placeholder="Pick up details, allergies, extra inclusions..."
                    />
                  </div>
                </div>
              </div>

              <div className="pt-6 flex justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setActiveTab('ai')}
                  className="px-5 py-2.5 rounded-lg border border-slate-200 font-semibold text-xs text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Discard
                </button>
                <button
                  type="submit"
                  className="px-6 bg-primary hover:bg-primary-hover text-white py-2.5 rounded-lg font-semibold text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Icons.Save className="h-4 w-4" />
                  Save External Booking
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
