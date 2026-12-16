import { useState, useEffect, FormEvent, ChangeEvent, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import {
  db,
  auth,
  handleFirestoreError,
  OperationType,
  provisionAuthUserBySuperadmin,
  sendUserPasswordReset,
} from '../lib/firebase';
import { signOut } from 'firebase/auth';
import { 
  collection, addDoc, updateDoc, deleteDoc, 
  doc, onSnapshot, serverTimestamp, query, orderBy,
  getDoc, setDoc, getDocs, collectionGroup, where, limit 
} from 'firebase/firestore';
import { Tour, TourPackage, PricingTier, AddOn, TransportOption, Coupon, PageContent, ImportantInfoSection, UrgencyPoint, Booking, Review, UserProfile, Guide, BlogPost, CommunicationSettings, SiteSettings, BookingLog, TourLabel, Category, TourType, LocationMeta, Inquiry } from '../types';
import RichTextEditor from '../components/RichTextEditor';
import { sendBookingEmail } from '../lib/emailService';
import { sendWhatsAppNotification, getWhatsAppLink, generateBookingMessage, sendCustomWhatsApp } from '../lib/whatsappService';
import { PWAInstallButton } from '../components/PWAInstallButton';
import * as LucideIcons from 'lucide-react';
const Icons = LucideIcons;
import { 
  Plus, Edit2, Trash2, Save, X, Check,
  Layout, Image as ImageIcon, DollarSign, Map as MapIcon, 
  Info, List, CheckCircle, ChevronRight, 
  PlusCircle, MinusCircle, MessageCircle, Database,
  Upload, Loader2, BarChart3, FileText, TrendingUp, 
  MessageSquare, Monitor, Users, CreditCard, Settings, Wallet,
  Calendar as CalendarIcon, LayoutGrid, Clock, Briefcase, Star,
  Layers, Users2, ChevronDown, PieChart, Tag, MapPin, Globe,
  ShieldAlert, BookOpen, ShieldCheck, Phone, CheckCheck, Copy,
  Sparkles, Wand2, Lightbulb, LogOut, LifeBuoy,
  Camera, Compass, Waves, Mountain, Sun, Tent,
  Bike, Bus, Car, Plane, Sailboat, Palmtree, Navigation, Activity,
  User, CheckCircle2, AlertCircle, FileCode, Terminal, ChevronLeft,
  Share2, Printer, XCircle, ExternalLink, UserCheck, ArrowRight,
  ArrowLeft, Clock4, Ban, Bot,
  Zap, Send, Mail, Search, Calculator, Package
} from 'lucide-react';

import { cn, formatPrice } from '../lib/utils';
import { uploadImage } from '../lib/imgbb';
import SimpleAnalyticsDashboard from '../components/Admin/SimpleAnalyticsDashboard';
import { usePlugins, issueRfidAndSyncBookingToLedger } from '../plugins/PluginContext';
import PluginMarketplace from '../plugins/PluginMarketplace';
import AccountingPlugin from '../plugins/AccountingPlugin';
import CRMPlugin from '../plugins/CRMPlugin';
import KioskPlugin from '../plugins/KioskPlugin';
import RFIDPlugin from '../plugins/RFIDPlugin';
import POSPlugin from '../plugins/POSPlugin';
import OTAPlugin from '../plugins/OTAPlugin';
import EntitySearchCombobox from '../components/Admin/EntitySearchCombobox';
import CustomerDatabaseView from '../components/Admin/CustomerDatabaseView';
import RedeemableInclusionsEditor, {
  buildDefaultRedeemableFromPlain,
} from '../components/Admin/RedeemableInclusionsEditor';
import RestaurantFnbHub from '../components/Admin/RestaurantFnbHub';
import FixedAssetsDepreciation from '../components/Admin/FixedAssetsDepreciation';
import CategoryModuleHub from '../components/Admin/CategoryModuleHub';
import { CATEGORY_MODULE_BY_KEY, resolveCategoryMenuKey } from '../lib/categoryModules';
import { ensureBookingInvoice, isInvoicePaymentMethod } from '../lib/bookingPayment';

interface NominatimResult {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  boundingbox: string[];
}

const OSMLocationSelector = ({ onLocationSelect }: { onLocationSelect: (url: string) => void }) => {
  const [queryText, setQueryText] = useState('');
  const [results, setResults] = useState<NominatimResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const searchLocation = async (text: string) => {
    if (text.length < 3) return;
    setLoading(true);
    setIsOpen(true);
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(text)}&limit=5`);
      const data = await response.json();
      setResults(data);
    } catch (error) {
      console.error('OSM Search error:', error);
    } finally {
      setLoading(false);
    }
  };

  // Debounced search
  useEffect(() => {
    const timer = setTimeout(() => {
      if (queryText) searchLocation(queryText);
    }, 500);
    return () => clearTimeout(timer);
  }, [queryText]);

  const selectPlace = (place: NominatimResult) => {
    const { lat, lon, boundingbox } = place;
    // OSM Embed URL format using bounding box
    const bbox = `${boundingbox[2]},${boundingbox[0]},${boundingbox[3]},${boundingbox[1]}`;
    const embedUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lon}`;
    onLocationSelect(embedUrl);
    setQueryText(place.display_name);
    setIsOpen(false);
  };

  return (
    <div className="relative group" ref={dropdownRef}>
      <div className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-primary transition-colors">
        <Search className="h-4 w-4" />
      </div>
      <input 
        value={queryText}
        onChange={(e) => setQueryText(e.target.value)}
        onFocus={() => queryText && setIsOpen(true)}
        className="w-full rounded-2xl border-2 border-orange-100 bg-orange-50/10 pl-11 pr-10 py-4 font-bold text-sm focus:border-primary focus:bg-white focus:outline-none transition-all shadow-sm"
        placeholder="Find location on OpenStreetMap..."
      />
      {loading && (
        <div className="absolute right-4 top-1/2 -translate-y-1/2">
          <Loader2 className="h-4 w-4 text-orange-500 animate-spin" />
        </div>
      )}

      {isOpen && results.length > 0 && (
        <div className="absolute z-50 w-full mt-2 bg-white rounded-2xl shadow-2xl border border-gray-100 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200">
          {results.map((result) => (
            <button
              key={result.place_id}
              type="button"
              onClick={() => selectPlace(result)}
              className="w-full text-left px-5 py-4 hover:bg-gray-50 flex items-start gap-3 transition-colors border-b border-gray-50 last:border-0"
            >
              <MapPin className="h-4 w-4 text-orange-500 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-gray-900 line-clamp-1">{result.display_name}</p>
                <p className="text-[10px] text-gray-400 font-medium uppercase tracking-widest">OpenStreetMap Result</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

import { generateTourData, GeneratedTour, generateBlogPostData, GeneratedBlogPost } from '../services/geminiService';
import { COUNTRIES, TIME_SLOTS } from '../constants';
import { 
  format, 
  startOfMonth, 
  endOfMonth, 
  startOfWeek, 
  endOfWeek, 
  eachDayOfInterval, 
  isSameMonth, 
  isSameDay, 
  addMonths, 
  addDays,
  isBefore,
  subMonths, 
  isToday,
  parseISO 
} from 'date-fns';

import GeneralSettings from '../components/Admin/GeneralSettings';
import OtaChannelsSettingsCard from '../components/Admin/OtaChannelsSettingsCard';
import PopupManager from '../components/Admin/PopupManager';
import BookingDetailModal from '../components/Admin/BookingDetailModal';
import BookingManagementPanel from '../components/Admin/BookingManager';
import StatsDashboard from '../components/Admin/StatsDashboard';
import BookingReports from '../components/Admin/BookingReports';
import PayoutManager from '../components/Admin/PayoutManager';
import BulkAvailabilityModal from '../components/Admin/BulkAvailabilityModal';
import ImportBooking from '../components/Admin/ImportBooking';
import TicketManager from '../components/Admin/TicketManager';
import GoogleAnalytics from './Dashboard/GoogleAnalytics';
import AIHubManager from '../components/Admin/AIHubManager';
import InventoryManager from '../components/Admin/InventoryManager';
import NfcWriteView from '../components/Admin/NfcWriteView';
import NfcReadView from '../components/Admin/NfcReadView';
import RedeemTopUpStation from '../components/Admin/RedeemTopUpStation';
import NfcBandInventoryView from '../components/Admin/NfcBandInventoryView';
import { StoredWristbandDoc } from '../components/Admin/nfcHubHelpers';
import AdminSidebar from '../components/Admin/AdminSidebar';
import {
  ALL_ASSIGNABLE_ROLES,
  ALL_ROLE_BADGE_MAP,
  NormalizedRole,
  STAFF_ROLES_META,
  canAccessMenu,
  canDirectDelete,
  canRegisterPhysicalBand,
  getDefaultMenuForRole,
  getRoleDisplayLabel,
  isBossRole,
  isManagerOrBoss,
  isRedeemOnlyStaffRole,
  isStaffDashboardRole,
  normalizeRole,
  setActiveRbacMatrix,
} from '../lib/rbac';
import { RbacRoleManager } from '../components/Admin/RbacRoleManager';
import { logSystemEvent, usePendingDeleteRequests } from '../lib/systemLogger';
import DeleteRequestModal, { DeleteRequestTarget } from '../components/Admin/DeleteRequestModal';
import OperationalDashboard from '../components/Admin/OperationalDashboard';
import RoleHomeWorkspaces from '../components/Admin/RoleHomeWorkspaces';
import { cacheActiveWristbands, useOfflineOpsSync } from '../lib/offlineOpsQueue';
import NfcScanActivityView from '../components/Admin/NfcScanActivityView';
import SystemLogsView from '../components/Admin/SystemLogsView';
import DatabaseBackupResetManager from '../components/Admin/DatabaseBackupResetManager';
import AgentManagementHub from '../components/Admin/AgentManagementHub';
import RoleScopedPOS from '../components/Admin/RoleScopedPOS';
import EnterpriseAccountingHub from '../components/Admin/EnterpriseAccounting/EnterpriseAccountingHub';
import {
  ACCOUNTING_NAV_SECTIONS,
  AccountingSectionId,
  isAccountingSectionId,
} from '../components/Admin/EnterpriseAccounting/accountingSchema';

type MenuId = 'dashboard' | 'module-boat' | 'module-tour' | 'module-watersport' | 'module-fnb' | 'module-package' | 'field-addons' | 'restaurant-fnb' | 'fixed-assets' | 'tours' | 'all-tours' | 'categories' | 'tour-types' | 'locations' | 'addons' | 'transports' | 'coupons' | 'schedule' | 'blog' | 'ai-hub' | 'analytics' | 'google-analytics' | 'reviews' | 'communication' | 'payments' | 'settings' | 'users' | 'users-admins' | 'users-suppliers' | 'users-agents' | 'users-customers' | 'payment-settings' | 'pages' | 'urgency-points' | 'timeslots' | 'bookings' | 'import-bookings' | 'guides' | 'overview' | 'inventory' | 'operations' | 'nfc-hub' | 'nfc-station' | 'nfc-write' | 'nfc-read' | 'nfc-bands' | 'nfc-activity' | 'content' | 'settings-group' | 'general-settings' | 'ota-settings' | 'popups-manager' | 'labels' | 'partners' | 'suppliers' | 'agents' | 'company-profile' | 'access-roles' | 'system-logs' | 'reports' | 'payouts' | 'live-inventory' | 'backup' | 'inquiries' | 'tickets' | 'enterprise-plugins' | 'plugin-marketplace' | 'plugin-accounting' | 'plugin-crm' | 'plugin-kiosk' | 'plugin-rfid' | 'plugin-pos' | 'plugin-ota' | 'inventory-manager' | 'inventory-activities' | 'inventory-meals' | 'inventory-rentals' | 'inventory-merchandise' | AccountingSectionId;
type Tab = 'basic' | 'content' | 'inclusions' | 'pricing' | 'itinerary' | 'addOns' | 'transports' | 'faq' | 'info' | 'seo';

const MetaManager = ({
  type,
  items,
  currentUserProfile,
  onRequestDelete,
}: {
  type: 'categories' | 'tour-types' | 'locations' | 'labels';
  items: (Category | TourType | LocationMeta | TourLabel)[];
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}) => {
  const [newValue, setNewValue] = useState('');
  const [newIcon, setNewIcon] = useState('');
  const [newColor, setNewColor] = useState('#10b981');
  const [isAdding, setIsAdding] = useState(false);
  const [editingItem, setEditingItem] = useState<any>(null);
  const [uploading, setUploading] = useState(false);
  
  const collectionName = type === 'categories' ? 'categories' : type === 'tour-types' ? 'tourTypes' : type === 'labels' ? 'tourLabels' : 'locationMeta';
  const label = type === 'categories' ? 'Category' : type === 'tour-types' ? 'Tour Type' : type === 'labels' ? 'Label' : 'Location';

  const PRESET_ICONS = [
    'Tag', 'Globe', 'MapPin', 'Camera', 'Compass', 'Waves', 'Mountain', 'Sun', 'Tent', 
    'Bike', 'Bus', 'Car', 'Plane', 'Sailboat', 'Palmtree', 'Navigation', 'Activity'
  ];

  const PRESET_COLORS = [
    '#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#6b7280', '#06b6d4', '#f97316'
  ];

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!newValue.trim()) return;
    try {
      const data = { 
        name: newValue,
        ...(type === 'categories' && { icon: newIcon }),
        ...(type === 'labels' && { color: newColor })
      };

      if (editingItem) {
        await updateDoc(doc(db, collectionName, editingItem.id), data);
        logSystemEvent({
          category: 'catalog',
          action: `${label} Updated`,
          entityType: collectionName,
          entityId: editingItem.id,
          summary: `Updated ${label} "${newValue}"`,
          actorProfile: currentUserProfile,
        });
        alert(`Success: ${label} updated!`);
      } else {
        const added = await addDoc(collection(db, collectionName), data);
        logSystemEvent({
          category: 'catalog',
          action: `${label} Created`,
          entityType: collectionName,
          entityId: added.id,
          summary: `Created ${label} "${newValue}"`,
          actorProfile: currentUserProfile,
        });
        alert(`Success: ${label} created!`);
      }
      
      setNewValue('');
      setNewIcon('');
      setNewColor('#10b981');
      setIsAdding(false);
      setEditingItem(null);
    } catch (error) {
      console.error(`Error saving ${label}`, error);
      alert(`Error: Failed to save ${label}. Check permissions.`);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file);
      setNewIcon(url);
    } catch (error) {
      console.error("Upload error", error);
      alert("Failed to upload icon");
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    const itemObj = items.find((i) => i.id === id);
    const targetName = itemObj?.name || id;
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
      onRequestDelete({
        targetCollection: collectionName,
        targetId: id,
        targetLabel: `${label}: ${targetName}`,
      });
      return;
    }
    if (confirm(`Delete this ${label}?`)) {
      await deleteDoc(doc(db, collectionName, id));
      logSystemEvent({
        category: 'catalog',
        action: `${label} Deleted`,
        entityType: collectionName,
        entityId: id,
        summary: `Deleted ${label} "${targetName}"`,
        actorProfile: currentUserProfile,
        severity: 'warning',
      });
    }
  };

  const startEdit = (item: any) => {
    setEditingItem(item);
    setNewValue(item.name);
    setNewIcon(item.icon || '');
    setIsAdding(true);
  };

  const IconDisplay = ({ icon, className }: { icon?: string, className?: string }) => {
    if (!icon) {
       if (type === 'categories') return <Tag className={cn("h-5 w-5", className)} />;
       if (type === 'tour-types') return <Globe className={cn("h-5 w-5", className)} />;
       return <MapPin className={cn("h-5 w-5", className)} />;
    }
    
    if (icon.startsWith('http')) {
      return <img src={icon} className={cn("h-5 w-5 object-contain", className)} referrerPolicy="no-referrer" />;
    }
    
    const IconComponent = (LucideIcons as any)[icon] || (type === 'categories' ? LucideIcons.Tag : type === 'tour-types' ? LucideIcons.Globe : LucideIcons.MapPin);
    return <IconComponent className={cn("h-5 w-5", className)} />;
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">{label} Management</h2>
          <p className="text-gray-500 font-medium">Add and organize your {label.toLowerCase()} descriptors.</p>
        </div>
        <button 
          onClick={() => {
            setIsAdding(true);
            setEditingItem(null);
            setNewValue('');
            setNewIcon('');
          }}
          className="bg-primary text-white px-6 py-3 rounded-[10px] font-bold text-sm tracking-wide flex items-center gap-2 shadow-lg shadow-orange-200"
        >
          <Plus className="h-4 w-4" /> Add New {label}
        </button>
      </div>

      {isAdding && (
        <form onSubmit={handleSave} className="bg-white p-8 rounded-[10px] border-2 border-primary border-dashed flex flex-col gap-6 motion-safe:animate-in motion-safe:slide-in-from-top-4 shadow-xl">
          <div className="flex items-center justify-between">
            <h3 className="text-[10px] font-black text-primary uppercase tracking-widest">
              {editingItem ? `Editing ${label}: ${editingItem.name}` : `Add New ${label}`}
            </h3>
          </div>
          <div className="flex gap-4 items-center">
            <input 
              autoFocus
              required
              placeholder={`Enter ${label.toLowerCase()} name...`}
              value={newValue}
              onChange={e => setNewValue(e.target.value)}
              className="flex-1 rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all font-bold"
            />
            <div className="flex gap-2">
              <button type="submit" className="bg-primary text-white px-8 py-4 rounded-[10px] font-black text-xs shadow-xl active:scale-95 transition-all">
                {editingItem ? 'Update' : 'Save'} {label}
              </button>
              <button type="button" onClick={() => {
                setIsAdding(false);
                setEditingItem(null);
              }} className="text-gray-400 font-bold px-4">Cancel</button>
            </div>
          </div>

          {type === 'categories' && (
            <div className="space-y-4 pt-4 border-t border-gray-100">
              <p className="text-xs font-black text-gray-400 uppercase tracking-widest">Category Icon</p>
              
              <div className="flex flex-wrap gap-2">
                {PRESET_ICONS.map(iconName => (
                  <button
                    key={iconName}
                    type="button"
                    onClick={() => setNewIcon(iconName)}
                    className={cn(
                      "p-3 rounded-xl border-2 transition-all",
                      newIcon === iconName ? "bg-primary border-primary text-white shadow-lg shadow-orange-100" : "bg-gray-50 border-gray-50 text-gray-400 hover:border-orange-200"
                    )}
                  >
                    <IconDisplay icon={iconName} />
                  </button>
                ))}
                
                <div className="relative">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleFileUpload}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                    id="icon-upload"
                  />
                  <label 
                    htmlFor="icon-upload"
                    className={cn(
                      "flex items-center justify-center p-3 rounded-[10px] border-2 border-dashed transition-all cursor-pointer h-[46px] w-[46px]",
                      newIcon.startsWith('http') ? "bg-primary border-primary text-white shadow-lg shadow-orange-100" : "border-gray-200 text-gray-400 hover:border-primary hover:text-primary"
                    )}
                  >
                    {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  </label>
                </div>
              </div>

              {newIcon.startsWith('http') && (
                <div className="flex items-center gap-3 p-4 bg-orange-50 rounded-[10px] border border-orange-100">
                  <img src={newIcon} className="h-8 w-8 object-contain" referrerPolicy="no-referrer" />
                  <p className="text-xs font-bold text-gray-600">Custom image uploaded</p>
                  <button type="button" onClick={() => setNewIcon('')} className="ml-auto text-red-500 font-bold text-xs">Remove</button>
                </div>
              )}
            </div>
          )}
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map(item => (
          <div key={item.id} className="bg-white p-6 rounded-[10px] border border-gray-100 shadow-sm flex items-center justify-between group hover:border-primary transition-all">
            <div className="flex items-center gap-3">
              <div className="h-12 w-12 bg-orange-50 rounded-[10px] flex items-center justify-center text-primary transition-transform group-hover:scale-110">
                <IconDisplay icon={(item as any).icon} />
              </div>
              <span className="font-extrabold text-gray-900 tracking-tight">{item.name}</span>
            </div>
            <div className="flex items-center gap-1">
              <button 
                onClick={() => startEdit(item)}
                className="p-2 text-gray-400 hover:text-primary transition-colors bg-gray-50 rounded-lg"
                title="Edit"
              >
                <Edit2 className="h-4 w-4" />
              </button>
              <button 
                onClick={() => handleDelete(item.id)}
                className="p-2 text-gray-300 hover:text-red-600 transition-colors bg-gray-50 rounded-lg"
                title="Delete"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const CouponManager = ({
  items,
  currentUserProfile,
  onRequestDelete,
}: {
  items: Coupon[];
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}) => {
  const [isAdding, setIsAdding] = useState(false);
  const [editingItem, setEditingItem] = useState<Coupon | null>(null);
  const [formData, setFormData] = useState<Partial<Coupon>>({ 
    code: '', 
    discountType: 'percentage', 
    discountValue: 0, 
    minBookingValue: 0, 
    isActive: true 
  });

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!formData.code?.trim()) return;
    try {
      if (editingItem) {
        await updateDoc(doc(db, 'coupons', editingItem.id), {
          ...formData,
          updatedAt: serverTimestamp()
        });
        logSystemEvent({
          category: 'accounting',
          action: 'Coupon Updated',
          entityType: 'coupons',
          entityId: editingItem.id,
          summary: `Updated promo coupon ${formData.code}`,
          actorProfile: currentUserProfile,
        });
        alert("Success: Coupon updated!");
      } else {
        const added = await addDoc(collection(db, 'coupons'), { 
          ...formData,
          createdAt: serverTimestamp()
        });
        logSystemEvent({
          category: 'accounting',
          action: 'Coupon Created',
          entityType: 'coupons',
          entityId: added.id,
          summary: `Created promo coupon ${formData.code}`,
          actorProfile: currentUserProfile,
        });
        alert("Success: Coupon created!");
      }
      setFormData({ code: '', discountType: 'percentage', discountValue: 0, minBookingValue: 0, isActive: true });
      setIsAdding(false);
      setEditingItem(null);
    } catch (error) {
      console.error("Error saving Coupon", error);
      alert("Error: Failed to save Coupon.");
    }
  };

  const handleDelete = async (id: string) => {
    const coupon = items.find((c) => c.id === id);
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
      onRequestDelete({
        targetCollection: 'coupons',
        targetId: id,
        targetLabel: `Coupon: ${coupon?.code || id}`,
      });
      return;
    }
    if (confirm(`Delete this Coupon?`)) {
      await deleteDoc(doc(db, 'coupons', id));
      logSystemEvent({
        category: 'accounting',
        action: 'Coupon Deleted',
        entityType: 'coupons',
        entityId: id,
        summary: `Deleted promo coupon ${coupon?.code || id}`,
        actorProfile: currentUserProfile,
        severity: 'warning',
      });
    }
  };

  const startEdit = (coupon: Coupon) => {
    setEditingItem(coupon);
    setFormData(coupon);
    setIsAdding(true);
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Coupons</h2>
          <p className="text-gray-500 font-medium">Create and manage discount codes for your tours.</p>
        </div>
        <button 
          onClick={() => {
            setIsAdding(true);
            setEditingItem(null);
            setFormData({ code: '', discountType: 'percentage', discountValue: 0, minBookingValue: 0, isActive: true });
          }}
          className="bg-primary text-white px-6 py-3 rounded-[10px] font-bold text-sm tracking-wide flex items-center gap-2 shadow-lg shadow-orange-200"
        >
          <Plus className="h-4 w-4" /> Add New Coupon
        </button>
      </div>

      {isAdding && (
        <form onSubmit={handleSave} className="bg-white p-8 rounded-[10px] border border-gray-100 space-y-6 motion-safe:animate-in motion-safe:slide-in-from-top-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-[10px] font-black text-primary uppercase tracking-widest">
              {editingItem ? `Editing Coupon: ${editingItem.code}` : 'Create New Coupon'}
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 items-end">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Coupon Code</label>
              <input 
                required
                placeholder="e.g. SUMMER25"
                value={formData.code}
                onChange={e => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
                className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Discount Type</label>
              <select 
                value={formData.discountType}
                onChange={e => setFormData({ ...formData, discountType: e.target.value as any })}
                className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none bg-white font-bold"
              >
                <option value="percentage">Percentage (%)</option>
                <option value="fixed">Fixed Amount ($)</option>
              </select>
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Discount Value</label>
              <input 
                required
                type="number"
                value={formData.discountValue}
                onChange={e => setFormData({ ...formData, discountValue: Number(e.target.value) })}
                className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Min. Booking ($)</label>
              <input 
                required
                type="number"
                value={formData.minBookingValue}
                onChange={e => setFormData({ ...formData, minBookingValue: Number(e.target.value) })}
                className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
              />
            </div>
          </div>
          <div className="flex justify-end gap-3 mt-4 pt-6 border-t border-gray-50">
             <button type="button" onClick={() => setIsAdding(false)} className="text-gray-400 font-bold px-4">Cancel</button>
             <button type="submit" className="bg-primary text-white px-10 py-4 rounded-[10px] font-bold text-sm tracking-wide shadow-xl active:scale-95 transition-all">Create Coupon</button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map(item => (
          <div key={item.id} className="bg-white p-6 rounded-[10px] border border-gray-100 shadow-sm flex flex-col gap-4 group hover:border-primary transition-all">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className="h-12 w-12 bg-orange-50 rounded-xl flex items-center justify-center text-primary">
                  <Tag className="h-6 w-6" />
                </div>
                <div>
                  <span className="font-bold text-gray-900 text-lg tracking-tight block">{item.code}</span>
                  <span className="text-sm font-semibold text-primary">
                    {item.discountType === 'percentage' ? `${item.discountValue}% Off` : `$${item.discountValue} Off`}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button 
                  onClick={() => startEdit(item)}
                  className="p-2 text-gray-400 hover:text-primary transition-colors bg-gray-50 rounded-lg"
                  title="Edit"
                >
                  <Edit2 className="h-4 w-4" />
                </button>
                <button 
                  onClick={() => handleDelete(item.id)}
                  className="p-2 text-gray-300 hover:text-red-500 transition-colors bg-gray-50 rounded-lg"
                  title="Delete"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="pt-4 border-t border-gray-50">
                <p className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Min. Spend: ${item.minBookingValue}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const PageManager = ({
    currentUserProfile,
    onRequestDelete,
}: {
    currentUserProfile?: UserProfile | null;
    onRequestDelete?: (target: DeleteRequestTarget) => void;
}) => {
    const [pages, setPages] = useState<PageContent[]>([]);
    const [editingPage, setEditingPage] = useState<Partial<PageContent> | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const unsubscribe = onSnapshot(collection(db, 'pages'), (snapshot) => {
            setPages(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as PageContent)));
            setLoading(false);
        });
        return unsubscribe;
    }, []);

    const handleSave = async (e: FormEvent) => {
        e.preventDefault();
        if (!editingPage?.title || !editingPage?.slug) return;

        try {
            const pageData = {
                title: editingPage.title,
                slug: editingPage.slug.toLowerCase().replace(/ /g, '-'),
                content: editingPage.content || '',
                seo: editingPage.seo || { title: '', description: '' },
                updatedAt: serverTimestamp()
            };

            if (editingPage.id) {
                await updateDoc(doc(db, 'pages', editingPage.id), pageData);
            } else {
                await addDoc(collection(db, 'pages'), pageData);
            }
            setEditingPage(null);
            alert("Page saved successfully!");
        } catch (err) {
            console.error(err);
            alert("Failed to save page.");
        }
    };

    if (loading) return (
        <div className="flex justify-center p-20"><Loader2 className="animate-spin text-primary" /></div>
    );

    return (
        <div className="space-y-8">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Static Pages</h2>
                    <p className="text-gray-500 font-medium">Manage your Terms and Conditions, Privacy Policy, and other content pages.</p>
                </div>
                <button 
                  onClick={() => setEditingPage({ title: '', slug: '', content: '' })}
                  className="bg-primary text-white px-6 py-3 rounded-[10px] font-bold text-sm tracking-wide flex items-center gap-2 shadow-lg shadow-orange-200"
                >
                  <Plus className="h-4 w-4" /> Create New Page
                </button>
            </div>

            {editingPage && (
                <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
                    <motion.div 
                      initial={{ opacity: 0, scale: 0.95, y: 20 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      className="bg-white rounded-[20px] shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col"
                    >
                        <div className="p-6 border-b border-gray-100 flex items-center justify-between">
                            <h3 className="text-xl font-black text-gray-900 tracking-tight">
                                {editingPage.id ? 'Edit Page' : 'New Page'}
                            </h3>
                            <button onClick={() => setEditingPage(null)} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
                                <X className="h-6 w-6 text-gray-400" />
                            </button>
                        </div>
                        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-8 space-y-6">
                            <div className="grid md:grid-cols-2 gap-6">
                                <div className="space-y-2">
                                    <label className="text-xs font-semibold text-gray-500">Page Title</label>
                                    <input 
                                      required
                                      value={editingPage.title}
                                      onChange={e => setEditingPage({ ...editingPage, title: e.target.value })}
                                      className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none font-bold"
                                      placeholder="e.g. Terms and Conditions"
                                    />
                                </div>
                                <div className="space-y-2">
                                    <label className="text-xs font-semibold text-gray-500">URL Slug</label>
                                    <input 
                                      required
                                      value={editingPage.slug}
                                      onChange={e => setEditingPage({ ...editingPage, slug: e.target.value.toLowerCase().replace(/ /g, '-') })}
                                      className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none font-bold text-gray-500"
                                      placeholder="e.g. terms-and-conditions"
                                      disabled={!!editingPage.id}
                                    />
                                </div>
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-semibold text-gray-500">Page Content (HTML/Markdown supported)</label>
                                <textarea 
                                  required
                                  rows={10}
                                  value={editingPage.content}
                                  onChange={e => setEditingPage({ ...editingPage, content: e.target.value })}
                                  className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none font-medium min-h-[200px]"
                                  placeholder="Paste your page content here..."
                                />
                            </div>

                            <div className="pt-6 border-t border-gray-100 space-y-4">
                                <div className="flex items-center gap-2 mb-2">
                                    <Icons.Share2 className="h-4 w-4 text-primary" />
                                    <h4 className="text-sm font-black text-gray-900 uppercase tracking-tight">SEO Settings (Custom Meta)</h4>
                                </div>
                                <div className="grid md:grid-cols-2 gap-4">
                                    <div className="space-y-1">
                                        <label className="text-[10px] font-bold text-gray-400 uppercase">Meta Title</label>
                                        <input 
                                            value={editingPage.seo?.title || ''}
                                            onChange={e => setEditingPage({ ...editingPage, seo: { ...editingPage.seo, title: e.target.value } })}
                                            className="w-full rounded-[8px] border border-gray-100 p-3 text-sm focus:border-primary outline-none"
                                            placeholder="SEO Browser Title"
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <label className="text-[10px] font-bold text-gray-400 uppercase">Meta Description</label>
                                        <textarea 
                                            value={editingPage.seo?.description || ''}
                                            onChange={e => setEditingPage({ ...editingPage, seo: { ...editingPage.seo, description: e.target.value } })}
                                            className="w-full rounded-[8px] border border-gray-100 p-3 text-sm focus:border-primary outline-none"
                                            rows={2}
                                            placeholder="Short SEO description..."
                                        />
                                    </div>
                                </div>
                            </div>
                            <div className="flex justify-end gap-3 pt-6 border-t border-gray-100">
                                <button type="button" onClick={() => setEditingPage(null)} className="px-8 py-4 font-bold text-gray-400">Cancel</button>
                                <button type="submit" className="bg-primary text-white px-12 py-4 rounded-[10px] font-bold text-sm tracking-wide shadow-xl active:scale-95 transition-all">
                                    {editingPage.id ? 'Save Changes' : 'Create Page'}
                                </button>
                            </div>
                        </form>
                    </motion.div>
                </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {pages.map(page => (
                    <div key={page.id} className="bg-white p-8 rounded-[10px] border border-gray-100 shadow-sm transition-all hover:border-primary group hover:shadow-md">
                        <div className="flex items-center justify-between mb-6">
                            <div className="h-14 w-14 rounded-[10px] bg-orange-50 text-primary flex items-center justify-center transition-transform group-hover:scale-110">
                                <FileText className="h-7 w-7" />
                            </div>
                            <div className="flex gap-2">
                                <button onClick={() => setEditingPage(page)} className="p-2 text-gray-400 hover:text-primary transition-colors hover:bg-gray-50 rounded-lg"><Edit2 className="h-5 w-5" /></button>
                                <button 
                                  onClick={async () => {
                                    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
                                      onRequestDelete({
                                        targetCollection: 'pages',
                                        targetId: page.id,
                                        targetLabel: `Page: ${page.title}`,
                                      });
                                      return;
                                    }
                                    if (confirm("Delete this page?")) {
                                      await deleteDoc(doc(db, 'pages', page.id));
                                      logSystemEvent({
                                        category: 'content',
                                        action: 'Static Page Deleted',
                                        entityType: 'pages',
                                        entityId: page.id,
                                        summary: `Deleted page "${page.title}"`,
                                        actorProfile: currentUserProfile,
                                        severity: 'warning',
                                      });
                                    }
                                  }}
                                  className="p-2 text-gray-400 hover:text-red-600 transition-colors hover:bg-red-50 rounded-lg"
                                >
                                    <Trash2 className="h-5 w-5" />
                                </button>
                            </div>
                        </div>
                        <h3 className="text-xl font-bold text-gray-900 tracking-tight mb-2 group-hover:text-primary transition-colors">{page.title}</h3>
                        <p className="text-sm font-semibold text-primary tracking-tight mb-4">/{page.slug}</p>
                        <p className="text-xs text-gray-500 line-clamp-3 font-medium leading-relaxed">
                            {(page.content || '').replace(/<[^>]*>/g, '').substring(0, 150)}...
                        </p>
                    </div>
                ))}
            </div>
        </div>
    );
};

const BookingTimeManager = () => {
    const [slots, setSlots] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const unsub = onSnapshot(doc(db, 'settings', 'timeslots'), (snap) => {
            if (snap.exists()) {
                setSlots(snap.data().slots || []);
            }
            setLoading(false);
        });
        return unsub;
    }, []);

    const toggleSlot = async (time: string) => {
        const newSlots = slots.includes(time) 
            ? slots.filter(s => s !== time) 
            : [...slots, time].sort();
        
        try {
            await setDoc(doc(db, 'settings', 'timeslots'), { slots: newSlots });
        } catch (err) {
            console.error(err);
        }
    };

    if (loading) return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-primary" /></div>;

    return (
        <div className="space-y-8 max-w-4xl mx-auto">
            <div className="flex flex-col gap-1">
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Global Time Slots</h2>
                <p className="text-gray-500 font-medium">Configure the default available 30-minute intervals for your tours.</p>
            </div>

            <div className="bg-white p-8 rounded-[10px] border border-gray-100 shadow-sm space-y-8">
                <div className="flex items-center gap-4 p-4 bg-primary/5 rounded-[10px] border border-primary/10">
                    <div className="h-10 w-10 bg-primary text-white rounded-lg flex items-center justify-center">
                        <Clock className="h-5 w-5" />
                    </div>
                    <div>
                        <p className="text-sm font-bold text-gray-900">Default Availability</p>
                        <p className="text-xs text-gray-500 font-medium">Selected slots will be available for customers at checkout by default.</p>
                    </div>
                </div>

                <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-3">
                    {TIME_SLOTS.map(time => {
                        const isSelected = slots.includes(time);
                        return (
                            <button
                                key={time}
                                onClick={() => toggleSlot(time)}
                                className={cn(
                                    "py-3 rounded-xl text-xs font-bold transition-all border-2",
                                    isSelected 
                                        ? "bg-primary text-white border-primary shadow-lg shadow-orange-100" 
                                        : "bg-white text-gray-400 border-gray-50 hover:border-orange-200"
                                )}
                            >
                                {time}
                            </button>
                        );
                    })}
                </div>

                <div className="pt-6 border-t border-gray-50 flex items-center justify-between">
                    <p className="text-xs font-bold text-gray-400 uppercase tracking-widest">
                        {slots.length} Active Slots Selected
                    </p>
                    <button 
                        onClick={async () => {
                            if(confirm("Clear all slots?")) await setDoc(doc(db, 'settings', 'timeslots'), { slots: [] });
                        }}
                        className="text-xs font-bold text-red-500 hover:underline"
                    >
                        Clear All
                    </button>
                </div>
            </div>
        </div>
    );
};

  const AnalyticsManager = ({ bookings, tours }: { bookings: Booking[], tours: Tour[] }) => {
    const [viewMode, setViewMode] = useState<'traffic' | 'sales'>('traffic');

    return (
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-gray-100 pb-5">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight text-left">Performance Analytics</h2>
            <p className="text-gray-500 font-medium text-left">Deep dive into your guest interactions, conversions, and booking metrics.</p>
          </div>
          
          <div className="bg-gray-100/60 p-1 rounded-xl flex gap-1 self-start select-none">
            <button
              onClick={() => setViewMode('traffic')}
              className={`px-4 py-2 rounded-lg text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
                viewMode === 'traffic'
                  ? 'bg-white text-gray-950 shadow-sm'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Icons.Globe className="w-3.5 h-3.5 text-primary" />
              Guest Traffic
            </button>
            <button
              onClick={() => setViewMode('sales')}
              className={`px-4 py-2 rounded-lg text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
                viewMode === 'sales'
                  ? 'bg-white text-gray-950 shadow-sm'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Icons.DollarSign className="w-3.5 h-3.5 text-primary" />
              Sales & Bookings
            </button>
          </div>
        </div>

        {viewMode === 'traffic' ? (
          <SimpleAnalyticsDashboard />
        ) : (
          <div className="space-y-8 animate-fadeIn text-left">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
               <div className="bg-white p-8 rounded-[20px] border border-gray-100 shadow-sm">
                  <p className="text-xs font-black text-gray-400 uppercase tracking-widest mb-2">Total Revenue</p>
                  <h3 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
                    ${bookings.reduce((sum, b) => sum + (b.totalAmount || 0), 0).toLocaleString()}
                  </h3>
                  <div className="mt-4 flex items-center gap-2 text-primary font-bold text-xs">
                     <Icons.TrendingUp className="h-4 w-4" /> Syncing with master systems
                  </div>
               </div>
               <div className="bg-white p-8 rounded-[20px] border border-gray-100 shadow-sm">
                  <p className="text-xs font-black text-gray-400 uppercase tracking-widest mb-2">Average Booking Value</p>
                  <h3 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight tabular-nums">
                    ${bookings.length > 0 ? Math.round(bookings.reduce((sum, b) => sum + (b.totalAmount || 0), 0) / bookings.length) : 0}
                  </h3>
                  <div className="mt-4 flex items-center gap-2 text-blue-600 font-bold text-xs">
                     <Icons.Users className="h-4 w-4" /> Based on {bookings.length} bookings
                  </div>
               </div>
               <div className="bg-white p-8 rounded-[20px] border border-gray-100 shadow-sm">
                  <p className="text-xs font-black text-gray-400 uppercase tracking-widest mb-2">Conversion Rate</p>
                  <h3 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight tabular-nums">3.2%</h3>
                  <div className="mt-4 flex items-center gap-2 text-slate-600 font-bold text-xs">
                     <Icons.Monitor className="h-4 w-4" /> From organic traffic
                  </div>
               </div>
            </div>

            <div className="bg-white p-8 rounded-[20px] border border-gray-100 shadow-sm">
               <h3 className="font-black text-gray-900 mb-8">Tour Popularity</h3>
               <div className="space-y-6">
                  {tours.slice(0, 5).map((tour, i) => {
                    const tourBookings = bookings.filter(b => b.tourId === tour.id).length;
                    const percentage = bookings.length > 0 ? (tourBookings / bookings.length) * 100 : 0;
                    return (
                      <div key={i} className="space-y-2">
                        <div className="flex justify-between items-end">
                          <span className="font-bold text-sm text-gray-900">{tour.title}</span>
                          <span className="text-xs font-black text-gray-500">{tourBookings} Bookings</span>
                        </div>
                        <div className="h-2 bg-gray-50 rounded-full overflow-hidden">
                          <div className="h-full bg-primary" style={{ width: `${Math.max(percentage * 5, 2)}%` }} />
                        </div>
                      </div>
                    );
                  })}
               </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const ReviewManager = ({
    tours,
    currentUserProfile,
    onRequestDelete,
  }: {
    tours: Tour[];
    currentUserProfile?: UserProfile | null;
    onRequestDelete?: (target: DeleteRequestTarget) => void;
  }) => {
    const [reviews, setReviews] = useState<Review[]>([]);
    const [loading, setLoading] = useState(true);
    const [showAddForm, setShowAddForm] = useState(false);
    const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
    const [newReview, setNewReview] = useState<Partial<Review>>({
      rating: 5,
      userName: '',
      nationality: 'Australia',
      title: '',
      comment: '',
      userPhoto: '',
      images: [],
      tourDate: new Date().toISOString().split('T')[0],
      status: 'approved'
    });
    const [targetTourId, setTargetTourId] = useState('');
    const [uploadingAvatar, setUploadingAvatar] = useState(false);
    const [uploadingImages, setUploadingImages] = useState(false);

    useEffect(() => {
      const q = query(collection(db, 'reviews'), orderBy('createdAt', 'desc'));
      const unsubscribe = onSnapshot(q, 
        (snapshot) => {
          setReviews(snapshot.docs.map(doc => ({ 
            id: doc.id, 
            refPath: doc.ref.path, // Store the path for easier matching
            ...doc.data() 
          } as any)));
          setLoading(false);
        },
        (error) => {
          console.error("Reviews snapshot error:", error);
          setLoading(false);
        }
      );
      return unsubscribe;
    }, []);

    const handleCreateReview = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!targetTourId || !newReview.userName || !newReview.comment) {
        alert("Please fill in all required fields.");
        return;
      }

      try {
        const tour = tours.find(t => t.id === targetTourId);
        const reviewData = {
          ...newReview,
          tourId: targetTourId,
          tourTitle: tour?.title || 'Tour',
          status: 'approved',
          isVerified: true,
          label: 'Verified Guest',
          createdAt: serverTimestamp(),
          userId: auth.currentUser?.uid || 'admin'
        };

        await addDoc(collection(db, 'reviews'), reviewData);

        // Recalculate rating
        const reviewsSnap = await getDocs(query(collection(db, 'reviews'), where('tourId', '==', targetTourId), where('status', '==', 'approved')));
        const approvedReviews = reviewsSnap.docs.map(d => d.data() as Review);
        const count = approvedReviews.length;
        const avg = count > 0 
          ? parseFloat((approvedReviews.reduce((sum, r) => sum + r.rating, 0) / count).toFixed(1))
          : 0;
            
        await updateDoc(doc(db, 'tours', targetTourId), {
          rating: avg,
          reviewsCount: count
        });

        alert("Review created successfully!");
        setShowAddForm(false);
        setNewReview({
          rating: 5,
          userName: '',
          nationality: 'Australia',
          title: '',
          comment: '',
          userPhoto: '',
          images: [],
          tourDate: new Date().toISOString().split('T')[0],
          status: 'approved'
        });
        setTargetTourId('');
      } catch (err) {
        console.error(err);
        alert("Error creating review");
      }
    };

    const handleDelete = async (review: any) => {
      if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
        onRequestDelete({
          targetCollection: 'reviews',
          targetId: review.id,
          targetLabel: `Review by ${review.userName || 'Guest'}`,
        });
        return;
      }
      if (confirm(`Delete review from ${review.userName}?`)) {
        try {
          const docRef = doc(db, review.refPath);
          const tourId = review.tourId;
          
          await deleteDoc(docRef);
          logSystemEvent({
            category: 'content',
            action: 'Review Deleted',
            entityType: 'reviews',
            entityId: review.id,
            summary: `Deleted review from ${review.userName || 'Guest'}`,
            actorProfile: currentUserProfile,
            severity: 'warning',
          });
          
          // Recalculate tour average rating
          if (tourId) {
            const reviewsSnap = await getDocs(query(collection(db, 'reviews'), where('tourId', '==', tourId), where('status', '==', 'approved')));
            const approvedReviews = reviewsSnap.docs.map(d => d.data() as Review);
            
            const count = approvedReviews.length;
            const avg = count > 0 
              ? parseFloat((approvedReviews.reduce((sum, r) => sum + r.rating, 0) / count).toFixed(1))
              : 0;
              
            await updateDoc(doc(db, 'tours', tourId), {
              rating: avg,
              reviewsCount: count
            });
          }
          alert("Review deleted.");
        } catch (error) {
          console.error("Error deleting", error);
        }
      }
    };

    const handleModerate = async (review: any, status: 'approved' | 'rejected') => {
      try {
        const docRef = doc(db, review.refPath);
        await updateDoc(docRef, { status });
        
        // Recalculate tour average rating
        const tourId = review.tourId;
        if (tourId) {
          const reviewsSnap = await getDocs(query(collection(db, 'reviews'), where('tourId', '==', tourId), where('status', '==', 'approved')));
          const approvedReviews = reviewsSnap.docs.map(d => d.data() as Review);
          
          const count = approvedReviews.length;
          const avg = count > 0 
            ? parseFloat((approvedReviews.reduce((sum, r) => sum + r.rating, 0) / count).toFixed(1))
            : 0;
            
          await updateDoc(doc(db, 'tours', tourId), {
            rating: avg,
            reviewsCount: count
          });
        }
        
        alert(`Review ${status}!`);
      } catch (error) {
        console.error("Error moderating", error);
      }
    };

    if (loading) return <div className="flex justify-center p-20"><Icons.Loader2 className="animate-spin text-primary" /></div>;

    return (
      <div className="space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Guest Reviews</h2>
          <p className="text-gray-500 font-medium text-sm">Monitor and moderate all client feedback across all tours.</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
           {/* View Switcher */}
           <div className="flex items-center bg-gray-50 p-1 rounded-xl border border-gray-100">
             <button 
               onClick={() => setViewMode('list')}
               className={cn(
                 "p-2 rounded-lg transition-all",
                 viewMode === 'list' ? "bg-white text-primary shadow-sm" : "text-gray-400 hover:text-gray-600"
               )}
               title="List View"
             >
               <Icons.List className="h-4 w-4" />
             </button>
             <button 
               onClick={() => setViewMode('grid')}
               className={cn(
                 "p-2 rounded-lg transition-all",
                 viewMode === 'grid' ? "bg-white text-primary shadow-sm" : "text-gray-400 hover:text-gray-600"
               )}
               title="Grid View"
             >
               <Icons.LayoutGrid className="h-4 w-4" />
             </button>
           </div>

           <button 
             onClick={() => setShowAddForm(!showAddForm)}
             className="bg-primary text-white px-6 py-3 rounded-[10px] font-black text-xs uppercase tracking-widest flex items-center gap-2 shadow-lg shadow-orange-100 hover:bg-orange-700 transition-all"
           >
             {showAddForm ? <Icons.X className="h-4 w-4" /> : <Icons.Plus className="h-4 w-4" />}
             {showAddForm ? 'Cancel' : 'Write Review'}
           </button>
           <div className="flex items-center gap-4 bg-orange-50 px-6 py-3 rounded-[10px] border border-orange-100">
              <div className="flex flex-col items-center">
                 <span className="text-xl font-black text-primary">{reviews.filter(r => (r as any).status === 'approved').length}</span>
                 <span className="text-[8px] font-black text-gray-400 uppercase tracking-widest leading-none">Approved</span>
              </div>
              <div className="w-px h-6 bg-orange-100" />
              <div className="flex flex-col items-center">
                 <span className="text-xl font-bold text-red-600 tabular-nums">{reviews.filter(r => !(r as any).status || (r as any).status === 'pending').length}</span>
                 <span className="text-[8px] font-black text-gray-400 uppercase tracking-widest leading-none">Pending</span>
              </div>
           </div>
        </div>
      </div>

        {showAddForm && (
          <form onSubmit={handleCreateReview} className="bg-white p-8 rounded-[10px] border border-orange-100 shadow-sm space-y-6 motion-safe:animate-in motion-safe:fade-in">
             <h3 className="font-black text-gray-900 uppercase tracking-widest text-xs">Create Professional Admin Review</h3>
             <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                <div className="space-y-2">
                   <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Select Tour</label>
                   <select 
                     value={targetTourId}
                     onChange={e => setTargetTourId(e.target.value)}
                     className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all"
                   >
                     <option value="">Select Tour...</option>
                     {tours.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
                   </select>
                </div>
                <div className="space-y-2">
                   <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Guest Name</label>
                   <input 
                     type="text" 
                     value={newReview.userName}
                     onChange={e => setNewReview({...newReview, userName: e.target.value})}
                     className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all"
                     placeholder="John Doe"
                   />
                </div>
                <div className="space-y-2">
                   <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Nationality</label>
                   <select 
                     value={newReview.nationality}
                     onChange={e => setNewReview({...newReview, nationality: e.target.value})}
                     className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all"
                   >
                     {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
                   </select>
                </div>
                <div className="space-y-2">
                   <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Guest Avatar</label>
                   <div className="flex items-center gap-4">
                     <div className="h-14 w-14 rounded-full bg-gray-50 border-2 border-dashed border-gray-200 flex items-center justify-center overflow-hidden">
                       {newReview.userPhoto ? (
                         <img src={newReview.userPhoto} className="h-full w-full object-cover" />
                       ) : (
                         <Icons.User className="h-6 w-6 text-gray-300" />
                       )}
                     </div>
                     <div className="flex-1">
                       <label className="relative cursor-pointer bg-white border-2 border-gray-100 px-4 py-2 rounded-lg text-[10px] font-bold text-gray-600 hover:border-primary transition-all inline-block">
                         {uploadingAvatar ? (
                           <div className="flex items-center gap-2">
                             <Icons.Loader2 className="h-3 w-3 animate-spin" />
                             Uploading...
                           </div>
                         ) : 'Choose Photo'}
                         <input 
                           type="file" 
                           className="hidden" 
                           accept="image/*"
                           onChange={async (e) => {
                             const file = e.target.files?.[0];
                             if (file) {
                               try {
                                 setUploadingAvatar(true);
                                 const url = await uploadImage(file);
                                 setNewReview({...newReview, userPhoto: url});
                               } catch (err) {
                                 alert("Upload failed");
                               } finally {
                                 setUploadingAvatar(false);
                               }
                             }
                           }}
                         />
                       </label>
                       {newReview.userPhoto && (
                         <button 
                           type="button" 
                           onClick={() => setNewReview({...newReview, userPhoto: ''})}
                           className="ml-2 text-[10px] font-bold text-red-500 underline"
                         >
                           Remove
                         </button>
                       )}
                     </div>
                   </div>
                </div>
                <div className="space-y-2">
                   <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Rating</label>
                   <input 
                     type="number" 
                     min="1" max="5"
                     value={newReview.rating}
                     onChange={e => setNewReview({...newReview, rating: parseInt(e.target.value)})}
                     className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all"
                   />
                </div>
                <div className="space-y-2">
                   <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Tour Date</label>
                   <input 
                     type="date" 
                     value={newReview.tourDate}
                     onChange={e => setNewReview({...newReview, tourDate: e.target.value})}
                     className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all"
                   />
                </div>
             </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Review Headline / Highlight</label>
              <input 
                type="text" 
                value={newReview.title || ''}
                onChange={e => setNewReview({...newReview, title: e.target.value})}
                className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all"
                placeholder="e.g. Unforgettable Sunrise Experience!"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Comment</label>
              <textarea 
                value={newReview.comment}
                onChange={e => setNewReview({...newReview, comment: e.target.value})}
                className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold focus:border-primary focus:bg-white focus:outline-none transition-all h-32"
                placeholder="Write the review content here..."
              />
            </div>

             <div className="space-y-4 pt-4 border-t border-gray-50">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Experience Photos (Optional)</label>
                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                  {(newReview.images || []).map((img, idx) => (
                    <div key={idx} className="relative aspect-square rounded-xl overflow-hidden border border-gray-100 group">
                      <img src={img} className="h-full w-full object-cover" />
                      <button 
                        type="button"
                        onClick={() => setNewReview({ ...newReview, images: newReview.images?.filter((_, i) => i !== idx) })}
                        className="absolute top-1 right-1 bg-white/90 p-1 rounded-full text-red-500 shadow-sm opacity-0 group-hover:opacity-100 transition-all"
                      >
                        <Icons.X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  <label className="aspect-square rounded-xl border-2 border-dashed border-gray-200 flex flex-col items-center justify-center gap-2 cursor-pointer hover:border-primary hover:bg-orange-50/10 transition-all">
                    {uploadingImages ? (
                      <Icons.Loader2 className="h-6 w-6 animate-spin text-primary" />
                    ) : (
                      <>
                        <Icons.Camera className="h-6 w-6 text-gray-300" />
                        <span className="text-[8px] font-black text-gray-400 uppercase">Add Photo</span>
                      </>
                    )}
                    <input 
                      type="file" 
                      className="hidden" 
                      multiple 
                      accept="image/*"
                      onChange={async (e) => {
                        const files = Array.from(e.target.files || []);
                        if (files.length > 0) {
                          try {
                            setUploadingImages(true);
                            const urls = await Promise.all(files.map(f => uploadImage(f)));
                            setNewReview({ ...newReview, images: [...(newReview.images || []), ...urls] });
                          } catch (err) {
                            alert("Upload failed");
                          } finally {
                            setUploadingImages(false);
                          }
                        }
                      }}
                    />
                  </label>
                </div>
             </div>

             <button type="submit" className="bg-primary text-white px-8 py-3 rounded-lg font-semibold text-xs uppercase tracking-wider hover:bg-primary-hover transition-colors cursor-pointer">
                Publish Verified Review
             </button>
          </form>
        )}

        <div className={cn(
          "grid gap-6",
          viewMode === 'grid' ? "grid-cols-1 md:grid-cols-2 xl:grid-cols-3" : "grid-cols-1"
        )}>
          {reviews.map(review => {
            const status = (review as any).status || 'pending';
            return (
              <div key={review.id} className={cn(
                "bg-white p-8 rounded-[10px] border shadow-sm flex flex-col gap-6 group transition-all",
                viewMode === 'list' ? "md:flex-row md:items-start" : "flex-col",
                status === 'approved' ? "border-orange-100" : status === 'rejected' ? "border-red-100 opacity-60" : "border-red-200 bg-red-50/20"
              )}>
                <div className={cn(
                  "h-16 w-16 bg-gray-50 rounded-full flex items-center justify-center shrink-0 border border-gray-100 overflow-hidden",
                  viewMode === 'grid' && "mx-auto"
                )}>
                  {review.userPhoto ? (
                    <img src={review.userPhoto} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="text-2xl font-black text-primary">{review.userName.charAt(0)}</span>
                  )}
                </div>
                <div className="flex-1 space-y-4">
                  <div className={cn(
                    "flex flex-col justify-between gap-4",
                    viewMode === 'list' ? "md:flex-row md:items-center" : "items-center text-center"
                  )}>
                    <div className="flex-1">
                      <div className={cn(
                        "flex items-center gap-3",
                        viewMode === 'grid' && "justify-center"
                      )}>
                        <h3 className="font-black text-gray-900 text-lg flex items-center gap-2">
                           {review.userName}
                           {review.nationality && (
                             <span className="text-[10px] font-bold bg-gray-100 text-gray-400 px-2 py-0.5 rounded-full flex items-center gap-1">
                               <Icons.Globe className="h-2.5 w-2.5" /> {review.nationality}
                             </span>
                           )}
                        </h3>
                        <span className={cn(
                          "px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest",
                          status === 'approved' ? "bg-orange-100 text-orange-700" : 
                          status === 'rejected' ? "bg-red-100 text-red-700" : "bg-red-50 text-red-700 border border-red-200"
                        )}>
                          {status}
                        </span>
                      </div>
                      <p className={cn(
                        "text-xs font-bold text-gray-400 flex flex-wrap items-center gap-2 mt-0.5",
                        viewMode === 'grid' && "justify-center"
                      )}>
                         <span className="flex items-center gap-2"><Icons.Calendar className="h-3 w-3" /> Traveled on {review.tourDate || 'Unknown Date'}</span>
                         {review.tourTitle && <span className="text-primary">• Experience: {review.tourTitle}</span>}
                      </p>
                    </div>
                    <div className="flex items-center gap-0.5 text-amber-500">
                      {[1, 2, 3, 4, 5].map(s => (
                        <Icons.Star key={s} className={cn("h-4 w-4", review.rating >= s ? "fill-current" : "text-gray-200")} />
                      ))}
                    </div>
                  </div>
                  <div className={cn(
                    "space-y-2",
                    viewMode === 'grid' && "text-center"
                  )}>
                     {review.title && <h4 className={cn("font-black text-slate-900", viewMode === 'list' ? "text-base" : "text-lg")}>{review.title}</h4>}
                     <p className="text-gray-600 text-sm leading-relaxed line-clamp-4">{review.comment}</p>
                  </div>
                  
                  {((review as any).images && (review as any).images.length > 0) ? (
                    <div className={cn(
                      "flex flex-wrap gap-2 mt-4",
                      viewMode === 'grid' && "justify-center"
                    )}>
                      {(review as any).images.map((img: string, idx: number) => (
                        <div key={idx} className="h-16 w-16 rounded-lg overflow-hidden border border-gray-100 shadow-sm cursor-zoom-in" onClick={() => window.open(img, '_blank')}>
                           <img src={img} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                        </div>
                      ))}
                    </div>
                  ) : review.image && (
                    <div className={cn(
                      "mt-4 rounded-xl overflow-hidden border border-gray-100 h-24 w-40 shadow-sm cursor-zoom-in",
                      viewMode === 'grid' && "mx-auto"
                    )} onClick={() => window.open(review.image, '_blank')}>
                       <img src={review.image} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                    </div>
                  )}
                  
                  <div className="pt-6 border-t border-gray-50 flex items-center justify-end gap-3 flex-wrap">
                    {status !== 'approved' && (
                      <button 
                        onClick={() => handleModerate(review, 'approved')}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-[10px] font-black uppercase tracking-widest hover:bg-orange-700 transition-all shadow-lg shadow-orange-100"
                      >
                        <Check className="h-3 w-3" /> Approve
                      </button>
                    )}
                    {status !== 'rejected' && (
                      <button 
                        onClick={() => handleModerate(review, 'rejected')}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white border-2 border-red-50 text-red-600 text-[10px] font-black uppercase tracking-widest hover:bg-red-50 transition-all"
                      >
                        <X className="h-3 w-3" /> Reject
                      </button>
                    )}
                    <button 
                      onClick={() => handleDelete(review)}
                      className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white border-2 border-gray-50 text-gray-400 text-[10px] font-black uppercase tracking-widest hover:bg-gray-50 transition-all"
                    >
                      <Trash2 className="h-3 w-3" /> Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {reviews.length === 0 && (
            <div className="p-20 text-center text-gray-400 bg-white rounded-[10px] border border-gray-100 border-dashed">
               No reviews collected yet.
            </div>
          )}
        </div>
      </div>
    );
  };  const UserManager = ({ users, setUsers, onDeleteUser, roleFilter, allTours = [], resetForm, setFormData, formData, setActiveMenu, currentUserProfile }: { 
    users: UserProfile[], 
    setUsers: (u: UserProfile[]) => void, 
    onDeleteUser: (u: UserProfile) => void, 
    roleFilter?: UserProfile['role'], 
    allTours?: Tour[],
    resetForm: () => void,
    setFormData: (f: any) => void,
    formData: any,
    setActiveMenu: (m: any) => void,
    currentUserProfile?: UserProfile | null
  }) => {
    const isSuperadmin = isBossRole(currentUserProfile?.role, currentUserProfile?.email);
    const canAssignRoles = isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email);
    const [loading, setLoading] = useState(false);
    const [creatingAccount, setCreatingAccount] = useState(false);
    const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
    const [isAddingPartner, setIsAddingPartner] = useState(false);
    const [newPassword, setNewPassword] = useState('');
    const [showNewPassword, setShowNewPassword] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);
    const [resettingUid, setResettingUid] = useState<string | null>(null);
    const [updatingRoleUid, setUpdatingRoleUid] = useState<string | null>(null);
    const [directoryCategoryTab, setDirectoryCategoryTab] = useState<'all' | 'staff' | 'partners' | 'customers'>('all');
    const [userNotice, setUserNotice] = useState<{
      type: 'success' | 'error' | 'info';
      text: string;
      credentials?: { email: string; password: string; roleLabel: string };
    } | null>(null);
    const [copiedCredentials, setCopiedCredentials] = useState(false);
    const [userSearch, setUserSearch] = useState('');

    const [newPartner, setNewPartner] = useState<Partial<UserProfile>>({
      role: roleFilter === 'admin' ? 'manager' : (roleFilter || 'reservation'),
      status: 'active',
      displayName: '',
      email: '',
      companyName: '',
      commissionRate: 10,
      discountRate: 15
    });

    const generateStrongPassword = () => {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
      const arr = new Uint32Array(12);
      if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
        window.crypto.getRandomValues(arr);
      } else {
        for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * chars.length);
      }
      let out = '';
      for (let i = 0; i < arr.length; i++) {
        out += chars[arr[i] % chars.length];
      }
      setNewPassword(out);
      setShowNewPassword(true);
    };

    // Update newPartner role if roleFilter changes
    useEffect(() => {
      if (roleFilter) {
        setNewPartner(prev => ({ ...prev, role: roleFilter === 'admin' ? 'manager' : roleFilter }));
      }
    }, [roleFilter]);

    useEffect(() => {
      const unsubscribe = onSnapshot(collection(db, 'users'), (snapshot) => {
        const list = snapshot.docs.map(d => ({ uid: d.id, ...d.data() } as UserProfile));
        list.sort((a, b) => {
          const ta = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt || 0).getTime();
          const tb = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt || 0).getTime();
          return tb - ta;
        });
        setUsers(list);
        setLoading(false);
      }, (error) => {
        console.warn('[UserManager] users snapshot notice:', error);
        setLoading(false);
      });
      return unsubscribe;
    }, []);

    const filteredUsers = useMemo(() => {
      let base = users;
      if (roleFilter === 'supplier' || roleFilter === 'agent') {
        base = users.filter(u => normalizeRole(u.role, u.email) === roleFilter);
      } else {
        if (directoryCategoryTab === 'staff') {
          base = users.filter(u => {
            const nr = normalizeRole(u.role, u.email);
            return (
              nr === 'boss' ||
              nr === 'manager' ||
              nr === 'reservation' ||
              nr === 'boat_staff' ||
              nr === 'tour_staff' ||
              nr === 'watersport_staff' ||
              nr === 'fnb_staff' ||
              nr === 'package_staff' ||
              nr === 'field' ||
              nr === 'operator' ||
              nr === 'band_admin' ||
              nr === 'accounting' ||
              nr === 'tour_operation'
            );
          });
        } else if (directoryCategoryTab === 'partners') {
          base = users.filter(u => {
            const nr = normalizeRole(u.role, u.email);
            return nr === 'supplier' || nr === 'agent';
          });
        } else if (directoryCategoryTab === 'customers') {
          base = users.filter(u => normalizeRole(u.role, u.email) === 'customer');
        }
      }
      const q = userSearch.trim().toLowerCase();
      if (!q) return base;
      return base.filter(u =>
        (u.displayName || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.publicEmail || '').toLowerCase().includes(q) ||
        (u.companyName || '').toLowerCase().includes(q) ||
        (u.phoneNumber || '').toLowerCase().includes(q) ||
        (u.role || '').toLowerCase().includes(q)
      );
    }, [users, roleFilter, directoryCategoryTab, userSearch]);

    const handleInlineRoleAssign = async (targetUser: UserProfile, nextRole: UserProfile['role']) => {
      if (!canAssignRoles) {
        setUserNotice({ type: 'error', text: 'Only Boss or Manager can assign user roles.' });
        return;
      }
      if (nextRole === 'boss' && !isSuperadmin) {
        setUserNotice({ type: 'error', text: 'Only Boss (Superadmin) can assign the Boss role.' });
        return;
      }
      const currentNorm = normalizeRole(targetUser.role, targetUser.email);
      if (currentNorm === nextRole) return;

      setUpdatingRoleUid(targetUser.uid);
      try {
        await updateDoc(doc(db, 'users', targetUser.uid), {
          role: nextRole,
          status: targetUser.status || 'active',
          updatedAt: serverTimestamp(),
        });
        logSystemEvent({
          category: 'user',
          action: 'User Role Assigned',
          entityType: 'users',
          entityId: targetUser.uid,
          summary: `Assigned role "${getRoleDisplayLabel(nextRole)}" (${nextRole}) to ${targetUser.displayName || targetUser.email} (was ${currentNorm})`,
          actorProfile: currentUserProfile,
        });
        setUserNotice({
          type: 'success',
          text: `Assigned role "${getRoleDisplayLabel(nextRole)}" to ${targetUser.displayName || targetUser.email}.`,
        });
      } catch (err: any) {
        setUserNotice({
          type: 'error',
          text: err?.message || 'Could not update user role.',
        });
      } finally {
        setUpdatingRoleUid(null);
      }
    };

    const handleSendPasswordReset = async (targetUser: UserProfile) => {
      if (!targetUser.email) {
        setUserNotice({ type: 'error', text: 'This account does not have an email address on file.' });
        return;
      }
      setResettingUid(targetUser.uid);
      setUserNotice(null);
      try {
        await sendUserPasswordReset(targetUser.email);
        logSystemEvent({
          category: 'user',
          action: 'Password Reset Sent',
          entityType: 'users',
          entityId: targetUser.uid,
          summary: `Sent password reset email to ${targetUser.displayName || targetUser.email} (${targetUser.email})`,
          actorProfile: currentUserProfile,
          severity: 'warning',
        });
        setUserNotice({
          type: 'success',
          text: `Password reset email sent to ${targetUser.email}. Ask the user to check their inbox or spam folder.`,
        });
      } catch (err: any) {
        let msg = err?.message || 'Could not send password reset email.';
        if (err?.code === 'auth/user-not-found') {
          msg = `No Firebase Auth login exists yet for ${targetUser.email}.`;
        } else if (err?.code === 'auth/invalid-email') {
          msg = `Invalid email address: ${targetUser.email}`;
        }
        setUserNotice({ type: 'error', text: msg });
      } finally {
        setResettingUid(null);
      }
    };

    const handleCreatePartner = async (e: React.FormEvent) => {
      e.preventDefault();
      setFormError(null);

      if (!isSuperadmin) {
        setFormError('Only Boss (Superadmin) is authorized to add new users.');
        return;
      }

      const cleanEmail = (newPartner.email || '').trim().toLowerCase();
      const cleanName = (newPartner.displayName || '').trim();
      const cleanPassword = newPassword.trim();

      if (!cleanEmail || !cleanName) {
        setFormError('Full name and email address are required.');
        return;
      }
      if (cleanPassword.length < 6) {
        setFormError('Password must be at least 6 characters.');
        return;
      }

      setCreatingAccount(true);
      try {
        // 1. Provision real Firebase Auth account immediately via isolated secondary app (no double signup, keeps Superadmin signed in)
        const authUser = await provisionAuthUserBySuperadmin({
          email: cleanEmail,
          password: cleanPassword,
          displayName: cleanName,
        });

        const isPartnerRole = newPartner.role === 'supplier' || newPartner.role === 'agent';
        const partnerData: Record<string, any> = {
          uid: authUser.uid,
          email: authUser.email,
          displayName: cleanName,
          role: newPartner.role || 'reservation',
          status: 'active',
          photoURL: `https://ui-avatars.com/api/?name=${encodeURIComponent(cleanName)}&background=C2410C&color=fff`,
          createdByUid: currentUserProfile?.uid || auth.currentUser?.uid || '',
          createdByEmail: currentUserProfile?.email || auth.currentUser?.email || '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        if (isPartnerRole) {
          partnerData.companyName = (newPartner.companyName || '').trim();
          if (newPartner.role === 'supplier') {
            partnerData.commissionRate = Number(newPartner.commissionRate || 0);
          } else {
            partnerData.discountRate = Number(newPartner.discountRate || 0);
          }
        }

        // 2. Write Firestore profile directly under the REAL Firebase Auth UID (never store password)
        await setDoc(doc(db, 'users', authUser.uid), partnerData);

        const roleLabel =
          ALL_ROLE_BADGE_MAP[newPartner.role || '']?.label || newPartner.role || 'Staff';

        logSystemEvent({
          category: 'user',
          action: 'User Account Provisioned',
          entityType: 'users',
          entityId: authUser.uid,
          summary: `Superadmin provisioned direct login account (${roleLabel}) for ${cleanName} (${authUser.email})`,
          actorProfile: currentUserProfile,
          severity: 'info',
        });

        setIsAddingPartner(false);
        setCopiedCredentials(false);
        setUserNotice({
          type: 'success',
          text: `${cleanName} (${roleLabel}) is ready to log in immediately — no second signup needed.`,
          credentials: {
            email: authUser.email,
            password: cleanPassword,
            roleLabel,
          },
        });
        setNewPassword('');
        setShowNewPassword(false);
        setNewPartner({
          role: roleFilter === 'admin' ? 'manager' : (roleFilter || 'reservation'),
          status: 'active',
          displayName: '',
          email: '',
          companyName: '',
          commissionRate: 10,
          discountRate: 15
        });
      } catch (error: any) {
        console.error('Error creating user', error);
        if (error?.code === 'permission-denied') {
          handleFirestoreError(error, OperationType.WRITE, 'users');
        }
        let msg = error?.message || 'Failed to create user account.';
        if (error?.code === 'auth/email-already-in-use') {
          msg = 'This email is already registered in Firebase Auth. Use Reset Password or edit their existing account instead.';
        } else if (error?.code === 'auth/weak-password') {
          msg = 'Password is too weak. Please use at least 6 characters (8+ recommended).';
        } else if (error?.code === 'auth/invalid-email') {
          msg = 'Please enter a valid email address.';
        } else if (error?.code === 'auth/operation-not-allowed') {
          msg = 'Email/Password sign-in is disabled in Firebase Console. Enable it under Authentication -> Sign-in method.';
        }
        setFormError(msg);
      } finally {
        setCreatingAccount(false);
      }
    };

    const handleSaveUser = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!editingUser) return;
      const targetCurrentNorm = normalizeRole(
        users.find(u => u.uid === editingUser.uid)?.role,
        editingUser.email
      );
      if (!isSuperadmin && (targetCurrentNorm === 'boss' || editingUser.role === 'boss' || editingUser.role === 'admin')) {
        setUserNotice({
          type: 'error',
          text: 'Only Boss (Superadmin) can modify or assign the Boss (Superadmin) role.',
        });
        return;
      }
      try {
        await updateDoc(doc(db, 'users', editingUser.uid), {
          role: editingUser.role,
          status: editingUser.status || 'active',
          commissionRate: Number(editingUser.commissionRate || 0),
          discountRate: Number(editingUser.discountRate || 0),
          companyName: editingUser.companyName || '',
          publicEmail: editingUser.publicEmail || '',
          taxId: editingUser.taxId || '',
          phoneNumber: editingUser.phoneNumber || '',
          website: editingUser.website || '',
          instagramUrl: editingUser.instagramUrl || '',
          facebookUrl: editingUser.facebookUrl || '',
          twitterUrl: editingUser.twitterUrl || '',
          tiktokUrl: editingUser.tiktokUrl || '',
          payoutMethod: editingUser.payoutMethod || null,
          updatedAt: serverTimestamp()
        });
        logSystemEvent({
          category: 'user',
          action: 'User Role / Profile Updated',
          entityType: 'users',
          entityId: editingUser.uid,
          summary: `Updated user ${editingUser.displayName || editingUser.email} to role ${editingUser.role}`,
          actorProfile: currentUserProfile,
        });
        setEditingUser(null);
        setUserNotice({
          type: 'success',
          text: `Updated profile and permissions for ${editingUser.displayName || editingUser.email}.`,
        });
      } catch (error: any) {
        console.error('Error updating user', error);
        setUserNotice({
          type: 'error',
          text: error?.message || 'Failed to update user profile.',
        });
      }
    };

    const handleDeleteUserLocal = async (user: UserProfile) => {
      setLoading(true);
      await onDeleteUser(user);
      setLoading(false);
    };

    if (loading) return <div className="flex justify-center p-20"><Icons.Loader2 className="animate-spin text-primary" /></div>;

    const roleName = roleFilter === 'admin' ? 'Staff & Admin' : roleFilter ? roleFilter.charAt(0).toUpperCase() + roleFilter.slice(1) : 'System';
    const isSelectedPartnerRole = newPartner.role === 'supplier' || newPartner.role === 'agent';

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">{roleName} Users</h2>
            <p className="text-sm text-slate-500 mt-0.5">Manage staff accounts, roles, and password resets.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder={`Search ${roleName.toLowerCase()} by name, email, company...`}
                className="w-full pl-8 pr-8 py-2 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-primary outline-none transition-colors"
              />
              {userSearch && (
                <button
                  type="button"
                  onClick={() => setUserSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
              <button
                type="button"
                onClick={() => setActiveMenu('access-roles')}
                className="px-4 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl font-semibold text-xs tracking-wide transition-colors flex items-center gap-2 cursor-pointer self-start sm:self-auto"
              >
                <Icons.ShieldCheck className="h-4 w-4 text-teal-600" />
                <span>Configure Roles (RBAC)</span>
              </button>
            {isSuperadmin ? (
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setNewPassword('');
                  setShowNewPassword(false);
                  setIsAddingPartner(true);
                }}
                className="px-5 py-2.5 bg-primary text-white rounded-xl font-semibold text-xs tracking-wide shadow-sm hover:bg-primary-hover transition-colors flex items-center gap-2 cursor-pointer self-start sm:self-auto"
              >
                <Icons.PlusCircle className="h-4 w-4" />
                <span>Add New {roleFilter === 'admin' ? 'Staff / User' : (roleFilter || 'User')}</span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-100 border border-slate-200 text-xs font-medium text-slate-600 self-start sm:self-auto">
                <Icons.Lock className="h-3.5 w-3.5 text-slate-500" />
                <span>Only Boss (Superadmin) can create new logins</span>
              </div>
            )}
          </div>
        </div>

        {(!roleFilter || roleFilter === 'admin') && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3 rounded-2xl border border-[#EEF2F6]">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'all' as const, label: 'All Accounts', count: users.length },
                {
                  id: 'staff' as const,
                  label: 'Staff Roles',
                  count: users.filter(u => {
                    const nr = normalizeRole(u.role, u.email);
                    return [
                      'boss',
                      'manager',
                      'reservation',
                      'counter',
                      'boat_staff',
                      'tour_staff',
                      'watersport_staff',
                      'fnb_staff',
                      'package_staff',
                      'field',
                      'operator',
                      'band_admin',
                      'accounting',
                      'tour_operation',
                    ].includes(nr);
                  }).length,
                },
                {
                  id: 'partners' as const,
                  label: 'Suppliers & Agents',
                  count: users.filter(u => ['supplier', 'agent'].includes(normalizeRole(u.role, u.email))).length,
                },
                {
                  id: 'customers' as const,
                  label: 'Customers / Unassigned',
                  count: users.filter(u => normalizeRole(u.role, u.email) === 'customer').length,
                },
              ].map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDirectoryCategoryTab(tab.id)}
                  className={cn(
                    'px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5',
                    directoryCategoryTab === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      'text-[10px] font-bold px-1.5 py-0.5 rounded-md tabular-nums',
                      directoryCategoryTab === tab.id
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-200/70 text-slate-600'
                    )}
                  >
                    {tab.count}
                  </span>
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500 font-medium px-2">
              Tip: Pick any role in the <strong className="text-slate-800">Role (Pick to Assign)</strong> column to change a user&apos;s access immediately.
            </p>
          </div>
        )}

        {userNotice && (
          <div
            className={cn(
              'rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs',
              userNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : userNotice.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-900'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            )}
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 font-semibold">
                {userNotice.type === 'success' ? (
                  <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                ) : (
                  <Icons.AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                )}
                <span>{userNotice.text}</span>
              </div>
              {userNotice.credentials && (
                <div className="flex flex-wrap items-center gap-2 pl-6 text-[11px] text-emerald-800">
                  <span className="font-mono bg-white/80 px-2 py-0.5 rounded border border-emerald-200">
                    Email: {userNotice.credentials.email}
                  </span>
                  <span className="font-mono bg-white/80 px-2 py-0.5 rounded border border-emerald-200">
                    Password: {userNotice.credentials.password}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!userNotice.credentials) return;
                      navigator.clipboard?.writeText(
                        `Caspla Bali Ops Login\nRole: ${userNotice.credentials.roleLabel}\nEmail: ${userNotice.credentials.email}\nPassword: ${userNotice.credentials.password}`
                      );
                      setCopiedCredentials(true);
                      setTimeout(() => setCopiedCredentials(false), 2500);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-emerald-700 text-white font-semibold hover:bg-emerald-800 cursor-pointer"
                  >
                    {copiedCredentials ? <Icons.Check className="h-3 w-3" /> : <Icons.Copy className="h-3 w-3" />}
                    <span>{copiedCredentials ? 'Copied' : 'Copy Login'}</span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setUserNotice(null)}
              className="text-slate-500 hover:text-slate-800 p-1 cursor-pointer self-end sm:self-center"
              aria-label="Dismiss notice"
            >
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-[#EEF2F6] shadow-2xs overflow-hidden">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#FAFBFD] border-b border-[#EEF2F6]">
                <th className="px-5 py-3.5 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">User Profile</th>
                <th className="px-5 py-3.5 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Role (Pick to Assign)</th>
                <th className="px-5 py-3.5 text-[11px] font-semibold text-slate-500 uppercase tracking-wider hidden sm:table-cell">Status</th>
                {roleFilter === 'supplier' && (
                  <th className="px-5 py-3.5 text-[11px] font-semibold text-slate-500 uppercase tracking-wider hidden md:table-cell">Tours</th>
                )}
                {(roleFilter === 'supplier' || roleFilter === 'agent') && (
                  <th className="px-5 py-3.5 text-[11px] font-semibold text-slate-500 uppercase tracking-wider hidden md:table-cell">Commission/Discount</th>
                )}
                <th className="px-5 py-3.5 text-[11px] font-semibold text-slate-500 uppercase tracking-wider text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF2F6]">
              {filteredUsers.map(u => {
                const nr = normalizeRole(u.role, u.email);
                const badge = ALL_ROLE_BADGE_MAP[nr] || ALL_ROLE_BADGE_MAP[u.role] || { label: u.role, badgeClass: 'bg-slate-100 text-slate-700' };
                const canEditTarget = isSuperadmin || (canAssignRoles && nr !== 'boss');
                const isPrimaryOwner = (u.email || '').trim().toLowerCase() === 'baliadventours@gmail.com';
                return (
                  <tr key={u.uid} className="hover:bg-[#FAFBFD] transition-colors group">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3 min-w-0">
                         <img src={u.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(u.displayName || u.email || 'U')}&background=0F172A&color=fff`} className="h-9 w-9 rounded-full border border-slate-200 shrink-0 object-cover" referrerPolicy="no-referrer" alt={u.displayName || 'User'} />
                         <div className="min-w-0">
                           <div className="flex items-center gap-1.5">
                             <p className="text-sm font-semibold text-slate-900 truncate">{u.displayName || 'Unnamed User'}</p>
                             {(u as any).preAssigned && (
                               <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                                 Pre-assigned
                               </span>
                             )}
                           </div>
                           <p className="text-xs text-slate-500 truncate">{u.email}</p>
                         </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                       {canEditTarget && !isPrimaryOwner ? (
                         <div className="flex items-center gap-2">
                           <select
                             value={nr}
                             disabled={updatingRoleUid === u.uid}
                             onChange={(e) => handleInlineRoleAssign(u, e.target.value as UserProfile['role'])}
                             className={cn(
                               'px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-200 bg-white hover:border-slate-300 focus:border-teal-600 focus:outline-none cursor-pointer transition-colors',
                               updatingRoleUid === u.uid && 'opacity-50'
                             )}
                           >
                             {ALL_ASSIGNABLE_ROLES.map(roleOpt => (
                               <option
                                 key={roleOpt.value}
                                 value={roleOpt.value}
                                 disabled={roleOpt.value === 'boss' && !isSuperadmin}
                               >
                                 {roleOpt.label}
                               </option>
                             ))}
                           </select>
                           {updatingRoleUid === u.uid && (
                             <Icons.Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600 shrink-0" />
                           )}
                         </div>
                       ) : (
                         <span className={cn(
                           'px-2.5 py-1 rounded-md text-[11px] font-semibold inline-flex items-center whitespace-nowrap',
                           badge.badgeClass
                         )}>
                           {badge.label}
                         </span>
                       )}
                    </td>
                    <td className="px-5 py-3.5 hidden sm:table-cell">
                       <div className="flex items-center gap-1.5">
                         <div className={cn(
                           'h-2 w-2 rounded-full',
                           u.status === 'active' || !u.status ? 'bg-emerald-500' :
                           u.status === 'pending' ? 'bg-red-500' : 'bg-rose-500'
                         )} />
                         <span className="text-xs font-medium capitalize text-slate-600">
                           {u.status || 'active'}
                         </span>
                       </div>
                    </td>
                    {roleFilter === 'supplier' && (
                      <td className="px-5 py-3.5 hidden md:table-cell">
                        <div className="flex flex-wrap gap-1 max-w-xs">
                          {allTours.filter(t => t.supplierId === u.uid).map(t => (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => window.open(`/tours/${t.slug}`, '_blank')}
                              className="bg-slate-100 text-[10px] font-semibold text-slate-600 px-2 py-1 rounded-md hover:bg-primary/10 hover:text-primary transition-all whitespace-nowrap cursor-pointer"
                              title={t.title}
                            >
                              {t.title}
                            </button>
                          ))}
                          {allTours.filter(t => t.supplierId === u.uid).length === 0 && (
                            <div className="flex flex-col items-center justify-center p-2 bg-slate-50 rounded-xl border border-dashed border-slate-200 w-full">
                              <span className="text-[10px] font-semibold text-slate-400">No Tours Assigned</span>
                              <button
                                type="button"
                                onClick={() => {
                                  resetForm();
                                  setFormData({ ...formData, supplierId: u.uid, supplierName: u.companyName || u.displayName });
                                  setActiveMenu('tours');
                                }}
                                className="text-[10px] font-semibold text-primary hover:underline mt-0.5 cursor-pointer"
                              >
                                + Create First Tour
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    )}
                    {(roleFilter === 'supplier' || roleFilter === 'agent') && (
                      <td className="px-5 py-3.5 text-xs font-semibold text-slate-800 tabular-nums hidden md:table-cell">
                        {u.role === 'supplier' ? `${u.commissionRate || 0}% Fee` :
                         u.role === 'agent' ? `${u.discountRate || 0}% Disc` :
                         '-'}
                      </td>
                    )}
                    <td className="px-5 py-3.5 text-right">
                       <div className="flex justify-end items-center gap-1.5">
                         <button
                           type="button"
                           onClick={() => handleSendPasswordReset(u)}
                           disabled={resettingUid === u.uid || !u.email}
                           className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-primary hover:bg-orange-50 rounded-lg border border-transparent hover:border-orange-200 transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                           title="Send Password Reset Email"
                         >
                            {resettingUid === u.uid ? (
                              <Icons.Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                            ) : (
                              <Icons.KeyRound className="h-3.5 w-3.5" />
                            )}
                            <span className="hidden lg:inline">Reset</span>
                         </button>
                         {canEditTarget && (
                           <button
                             type="button"
                             onClick={() => setEditingUser(u)}
                             className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                             title="Edit User"
                           >
                              <Icons.Settings className="h-4 w-4" />
                           </button>
                         )}
                         {nr !== 'boss' && (
                           <button
                             type="button"
                             onClick={() => handleDeleteUserLocal(u)}
                             className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                             title="Delete User"
                           >
                              <Icons.Trash2 className="h-4 w-4" />
                           </button>
                         )}
                       </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Add New User Modal (Boss / Superadmin ONLY — Direct Firebase Auth Provisioning) */}
        <AnimatePresence>
          {isAddingPartner && isSuperadmin && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => !creatingAccount && setIsAddingPartner(false)}
                className="absolute inset-0 bg-slate-950/55 backdrop-blur-xs"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 16 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 16 }}
                className="relative w-full max-w-xl bg-white rounded-[28px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh] border border-[#EEF2F6]"
              >
                <div className="px-7 py-6 flex items-center justify-between border-b border-[#EEF2F6] flex-shrink-0">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 tracking-tight">
                      Create New {roleFilter ? roleName : 'User'}
                    </h3>
                    <p className="text-slate-500 text-xs mt-0.5">
                      Superadmin direct registration — account can sign in immediately.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => !creatingAccount && setIsAddingPartner(false)}
                    className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 cursor-pointer"
                  >
                    <Icons.X className="h-5 w-5" />
                  </button>
                </div>

                <div className="px-7 py-5 space-y-5 overflow-y-auto custom-scrollbar flex-grow">
                  {formError && (
                    <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-xs font-semibold text-rose-800 flex items-start gap-2">
                      <Icons.AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{formError}</span>
                    </div>
                  )}

                  <form onSubmit={handleCreatePartner} id="create-partner-form" className="space-y-5">
                    {(!roleFilter || roleFilter === 'admin') && (
                      <div className="space-y-2">
                         <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                           Access Role
                         </label>
                         <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {(['boss', 'manager', 'reservation', 'accounting', 'counter', 'field', 'operator', 'tour_staff', 'watersport_staff', 'boat_staff', 'fnb_staff', 'package_staff', 'band_admin', 'tour_operation', 'supplier', 'agent', 'customer'] as UserProfile['role'][]).map(r => (
                              <button
                                key={r}
                                type="button"
                                onClick={() => setNewPartner({...newPartner, role: r})}
                                className={cn(
                                  'px-3 py-2.5 rounded-xl border text-xs font-semibold text-left transition-colors cursor-pointer',
                                  newPartner.role === r
                                    ? 'border-primary bg-[#F0FDFA] text-primary-hover'
                                    : 'border-[#EEF2F6] bg-white text-slate-700 hover:border-slate-300'
                                )}>
                                 {ALL_ROLE_BADGE_MAP[r]?.label || r}
                              </button>
                            ))}
                         </div>
                      </div>
                    )}

                    <div className="space-y-4">
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                          Full Name
                        </label>
                        <input
                          required
                          type="text"
                          value={newPartner.displayName}
                          onChange={(e) => setNewPartner({...newPartner, displayName: e.target.value})}
                          className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 px-3.5 text-sm font-medium text-slate-900 outline-none transition-colors"
                          placeholder="e.g. Made Putra"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                          Login Email
                        </label>
                        <input
                          required
                          type="email"
                          autoComplete="off"
                          value={newPartner.email}
                          onChange={(e) => setNewPartner({...newPartner, email: e.target.value})}
                          className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 px-3.5 text-sm font-medium text-slate-900 outline-none transition-colors"
                          placeholder="staff@casplabali.com"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                            Initial Password
                          </label>
                          <button
                            type="button"
                            onClick={generateStrongPassword}
                            className="text-[11px] font-semibold text-primary hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Icons.Wand2 className="h-3 w-3" />
                            <span>Generate Password</span>
                          </button>
                        </div>
                        <div className="relative">
                          <input
                            required
                            minLength={6}
                            type={showNewPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 pl-3.5 pr-10 text-sm font-medium text-slate-900 outline-none transition-colors font-mono"
                            placeholder="Minimum 6 characters"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewPassword((v) => !v)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                          >
                            {showNewPassword ? <Icons.EyeOff className="h-4 w-4" /> : <Icons.Eye className="h-4 w-4" />}
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          Creates the login immediately — the user can sign in right away without registering again.
                        </p>
                      </div>

                      {isSelectedPartnerRole && (
                        <>
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                              Company Name
                            </label>
                            <input
                              type="text"
                              value={newPartner.companyName}
                              onChange={(e) => setNewPartner({...newPartner, companyName: e.target.value})}
                              className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 px-3.5 text-sm font-medium text-slate-900 outline-none transition-colors"
                              placeholder="e.g. Bali Tours Ltd."
                            />
                          </div>

                          <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                                {newPartner.role === 'supplier' ? 'Commission Fee (%)' : 'Wholesale Discount (%)'}
                              </label>
                              <input
                                type="number"
                                value={newPartner.role === 'supplier' ? newPartner.commissionRate : newPartner.discountRate}
                                onChange={(e) => setNewPartner({
                                  ...newPartner,
                                  [newPartner.role === 'supplier' ? 'commissionRate' : 'discountRate']: Number(e.target.value)
                                })}
                                className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 px-3.5 text-sm font-semibold text-slate-900 outline-none tabular-nums"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                                Account Status
                              </label>
                              <div className="flex h-[42px] items-center px-3.5 bg-[#F4F6F8] rounded-xl">
                                <span className="h-2 w-2 rounded-full bg-emerald-500 mr-2" />
                                <span className="text-xs font-semibold text-slate-800">Active</span>
                              </div>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </form>
                </div>

                <div className="px-7 py-4 bg-[#FAFBFD] border-t border-[#EEF2F6] flex gap-3 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsAddingPartner(false)}
                    disabled={creatingAccount}
                    className="flex-1 py-3 bg-white text-slate-600 border border-slate-200 rounded-xl text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    form="create-partner-form"
                    disabled={creatingAccount}
                    className="flex-[2] py-3 bg-primary text-white rounded-xl text-xs font-semibold hover:bg-primary-hover transition-colors shadow-xs disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {creatingAccount ? (
                      <>
                        <Icons.Loader2 className="h-4 w-4 animate-spin" />
                        <span>Creating Login Account...</span>
                      </>
                    ) : (
                      <span>Create Account</span>
                    )}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* User Edit Modal */}
        <AnimatePresence>
          {editingUser && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setEditingUser(null)}
                className="absolute inset-0 bg-slate-950/55 backdrop-blur-xs"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 16 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 16 }}
                className="relative w-full max-w-xl bg-white rounded-[28px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh] border border-[#EEF2F6]"
              >
                <div className="px-7 py-6 flex items-center justify-between border-b border-[#EEF2F6] flex-shrink-0">
                  <div className="flex items-center gap-3.5">
                    <img src={editingUser.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(editingUser.displayName || 'U')}&background=0F172A&color=fff`} className="h-11 w-11 rounded-full border border-slate-200 object-cover" referrerPolicy="no-referrer" alt={editingUser.displayName || 'User'} />
                    <div>
                      <h3 className="text-lg font-bold text-slate-900 tracking-tight">Edit User Profile</h3>
                      <p className="text-slate-500 text-xs">{editingUser.displayName} · {editingUser.email}</p>
                    </div>
                  </div>
                  <button type="button" onClick={() => setEditingUser(null)} className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 cursor-pointer">
                    <Icons.X className="h-5 w-5" />
                  </button>
                </div>

                <div className="px-7 py-5 space-y-6 overflow-y-auto custom-scrollbar flex-grow">
                  <form onSubmit={handleSaveUser} id="edit-user-form" className="space-y-5 pb-2">
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">Access Role</label>
                        <select
                          value={editingUser.role === 'admin' ? 'boss' : editingUser.role}
                          onChange={(e) => setEditingUser({...editingUser, role: e.target.value as any})}
                          className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 px-3.5 text-sm font-semibold text-slate-900 outline-none"
                        >
                          {STAFF_ROLES_META.filter(r => isSuperadmin || r.value !== 'boss').map(r => (
                            <option key={r.value} value={r.value}>{r.label}</option>
                          ))}
                          <option value="supplier">Supplier (Vendor)</option>
                          <option value="agent">Agent (Wholesale)</option>
                          <option value="customer">Customer</option>
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">Account Status</label>
                        <select
                          value={editingUser.status || 'active'}
                          onChange={(e) => setEditingUser({...editingUser, status: e.target.value as any})}
                          className="w-full bg-[#F4F6F8] border border-transparent focus:border-primary focus:bg-white rounded-xl py-2.5 px-3.5 text-sm font-semibold text-slate-900 outline-none"
                        >
                          <option value="active">Active</option>
                          <option value="pending">Pending Approval</option>
                          <option value="suspended">Suspended</option>
                        </select>
                      </div>
                    </div>

                    {/* Password Reset Action Card */}
                    <div className="rounded-2xl border border-[#EEF2F6] bg-[#FAFBFD] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="h-9 w-9 rounded-xl bg-white border border-[#EEF2F6] text-primary flex items-center justify-center shrink-0">
                          <Icons.KeyRound className="h-4 w-4" />
                        </div>
                        <div>
                          <h4 className="text-xs font-bold text-slate-900">Password Recovery</h4>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Send a secure password reset link directly to {editingUser.email}.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSendPasswordReset(editingUser)}
                        disabled={resettingUid === editingUser.uid || !editingUser.email}
                        className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:border-primary hover:text-primary text-xs font-semibold text-slate-700 transition-colors shrink-0 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {resettingUid === editingUser.uid ? (
                          <Icons.Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Icons.Mail className="h-3.5 w-3.5" />
                        )}
                        <span>Send Reset Link</span>
                      </button>
                    </div>

                    {editingUser.role === 'supplier' && (
                      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-6 bg-purple-50/50 p-6 rounded-3xl border border-purple-100">
                        <div className="flex items-center gap-3 mb-2">
                          <Icons.Store className="h-5 w-5 text-purple-600" />
                          <h4 className="text-sm font-black text-purple-900 uppercase tracking-tight">Supplier Configuration</h4>
                        </div>
                        <div className="grid grid-cols-2 gap-6">
                          <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">Platform Commission (%)</label>
                            <input
                              type="number"
                              value={editingUser.commissionRate}
                              onChange={(e) => setEditingUser({...editingUser, commissionRate: Number(e.target.value)})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                              placeholder="e.g. 15"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">Company Name</label>
                            <input
                              type="text"
                              value={editingUser.companyName}
                              onChange={(e) => setEditingUser({...editingUser, companyName: e.target.value})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                                placeholder="Legal Entity Name"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">Public / Support Email</label>
                            <input
                              type="email"
                              value={editingUser.publicEmail}
                              onChange={(e) => setEditingUser({...editingUser, publicEmail: e.target.value})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                              placeholder="For guest contact"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-6">
                           <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">WhatsApp / Phone</label>
                            <input
                              type="text"
                              value={editingUser.phoneNumber}
                              onChange={(e) => setEditingUser({...editingUser, phoneNumber: e.target.value})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                              placeholder="+62..."
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">Website</label>
                            <input
                              type="url"
                              value={editingUser.website}
                              onChange={(e) => setEditingUser({...editingUser, website: e.target.value})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                              placeholder="https://..."
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-6">
                           <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">Instagram</label>
                            <input
                              type="text"
                              value={editingUser.instagramUrl}
                              onChange={(e) => setEditingUser({...editingUser, instagramUrl: e.target.value})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                              placeholder="@handle or URL"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-[10px] font-black text-purple-400 uppercase tracking-widest px-1">Facebook</label>
                            <input
                              type="text"
                              value={editingUser.facebookUrl}
                              onChange={(e) => setEditingUser({...editingUser, facebookUrl: e.target.value})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                              placeholder="URL"
                            />
                          </div>
                        </div>

                        <div className="pt-4 border-t border-purple-100">
                          <div className="flex items-center gap-3 mb-4">
                            <Icons.Wallet className="h-4 w-4 text-purple-600" />
                            <h5 className="text-[10px] font-black text-purple-900 uppercase tracking-widest">Payout Settings</h5>
                          </div>
                          
                          <div className="space-y-4">
                            <select
                              value={editingUser.payoutMethod?.type || 'bank_transfer'}
                              onChange={(e) => setEditingUser({
                                ...editingUser, 
                                payoutMethod: { 
                                  ...(editingUser.payoutMethod || { type: 'bank_transfer' }), 
                                  type: e.target.value as any 
                                }
                              })}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                            >
                              <option value="bank_transfer">Bank Transfer</option>
                              <option value="paypal">PayPal</option>
                              <option value="other">Other Method</option>
                            </select>

                            {(!editingUser.payoutMethod || editingUser.payoutMethod.type === 'bank_transfer') && (
                              <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1">
                                  <label className="text-[9px] font-bold text-gray-400 uppercase ml-1">Bank Name</label>
                                  <input 
                                    type="text" 
                                    value={editingUser.payoutMethod?.bankName || ''}
                                    onChange={(e) => setEditingUser({
                                      ...editingUser,
                                      payoutMethod: { ...editingUser.payoutMethod!, type: 'bank_transfer', bankName: e.target.value }
                                    })}
                                    className="w-full bg-white border-none rounded-xl py-2 px-3 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-[9px] font-bold text-gray-400 uppercase ml-1">Account Number</label>
                                  <input 
                                    type="text" 
                                    value={editingUser.payoutMethod?.accountNumber || ''}
                                    onChange={(e) => setEditingUser({
                                      ...editingUser,
                                      payoutMethod: { ...editingUser.payoutMethod!, type: 'bank_transfer', accountNumber: e.target.value }
                                    })}
                                    className="w-full bg-white border-none rounded-xl py-2 px-3 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                                  />
                                </div>
                                <div className="space-y-1 col-span-2">
                                  <label className="text-[9px] font-bold text-gray-400 uppercase ml-1">Account Holder</label>
                                  <input 
                                    type="text" 
                                    value={editingUser.payoutMethod?.accountHolder || ''}
                                    onChange={(e) => setEditingUser({
                                      ...editingUser,
                                      payoutMethod: { ...editingUser.payoutMethod!, type: 'bank_transfer', accountHolder: e.target.value }
                                    })}
                                    className="w-full bg-white border-none rounded-xl py-2 px-3 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                                  />
                                </div>
                              </div>
                            )}

                            {editingUser.payoutMethod?.type === 'paypal' && (
                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase ml-1">PayPal Email</label>
                                <input 
                                  type="email" 
                                  value={editingUser.payoutMethod?.paypalEmail || ''}
                                  onChange={(e) => setEditingUser({
                                    ...editingUser,
                                    payoutMethod: { ...editingUser.payoutMethod!, type: 'paypal', paypalEmail: e.target.value }
                                  })}
                                  className="w-full bg-white border-none rounded-xl py-2 px-3 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                                />
                              </div>
                            )}

                            {editingUser.payoutMethod?.type === 'other' && (
                              <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase ml-1">Payout Details</label>
                                <textarea 
                                  rows={2}
                                  value={editingUser.payoutMethod?.details || ''}
                                  onChange={(e) => setEditingUser({
                                    ...editingUser,
                                    payoutMethod: { ...editingUser.payoutMethod!, type: 'other', details: e.target.value }
                                  })}
                                  className="w-full bg-white border-none rounded-xl py-2 px-3 text-sm font-bold focus:ring-2 focus:ring-purple-200"
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </motion.div>
                    )}

                    {editingUser.role === 'agent' && (
                      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-6 bg-blue-50/50 p-6 rounded-3xl border border-blue-100">
                        <div className="flex items-center gap-3 mb-2">
                          <Icons.BadgePercent className="h-5 w-5 text-blue-600" />
                          <h4 className="text-sm font-black text-blue-900 uppercase tracking-tight">Agent Configuration</h4>
                        </div>
                        <div className="grid grid-cols-2 gap-6">
                          <div className="space-y-2">
                            <label className="text-[10px] font-black text-blue-400 uppercase tracking-widest px-1">Base Discount (%)</label>
                            <input
                              type="number"
                              value={editingUser.discountRate}
                              onChange={(e) => setEditingUser({...editingUser, discountRate: Number(e.target.value)})}
                              className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-blue-200"
                              placeholder="e.g. 10"
                            />
                          </div>
                          <div className="space-y-2">
                             <label className="text-[10px] font-black text-blue-400 uppercase tracking-widest px-1">Company / Branch</label>
                             <input
                               type="text"
                               value={editingUser.companyName}
                               onChange={(e) => setEditingUser({...editingUser, companyName: e.target.value})}
                               className="w-full bg-white border-none rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-blue-200"
                               placeholder="Agency Name"
                             />
                           </div>
                        </div>
                      </motion.div>
                    )}

                  </form>
                </div>

                <div className="p-6 bg-gray-50 border-t border-gray-100 flex gap-4 flex-shrink-0">
                  <button
                    type="submit"
                    form="edit-user-form"
                    className="flex-1 bg-primary text-white rounded-lg py-3.5 font-semibold uppercase text-xs tracking-wider shadow-xs hover:bg-primary-hover transition-colors cursor-pointer font-sans"
                  >
                    Commit Changes
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingUser(null)}
                    className="flex-1 bg-white text-gray-500 border border-gray-200 rounded-2xl py-4 font-black uppercase text-[10px] tracking-widest hover:bg-gray-100 transition-all active:scale-95 font-sans"
                  >
                    Discard
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const PaymentManager = () => {
  const [settings, setSettings] = useState({
    paypalClientId: '',
    paypalSecret: '',
    paypalSandboxClientId: '',
    paypalSandboxSecret: '',
    paypalMode: 'sandbox' as 'live' | 'sandbox',
    isPaypalEnabled: false,
    creditCardEnabled: false,
    bankName: '',
    accountNumber: '',
    accountHolder: '',
    swiftCode: '',
    bankInstructions: '',
    isPayOnArrivalEnabled: true
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const docRef = doc(db, 'settings', 'payment');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          setSettings(docSnap.data() as any);
        }
      } catch (err) {
        console.error("Error fetching settings", err);
      } finally {
        setLoading(false);
      }
    };
    fetchSettings();
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await setDoc(doc(db, 'settings', 'payment'), settings);
      alert("Success: Payment configuration saved!");
    } catch (err) {
      console.error(err);
      alert("Error: Failed to save configuration. Check permissions.");
    }
  };

  if (loading) return (
    <div className="flex flex-col items-center justify-center p-20 space-y-4">
      <Loader2 className="h-8 w-8 text-primary animate-spin" />
      <p className="text-gray-400 font-bold text-xs tracking-widest uppercase">Loading encrypted settings...</p>
    </div>
  );

  return (
    <div className="space-y-8 max-w-4xl mx-auto">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Payment Gateways</h2>
        <p className="text-gray-500 font-medium">Configure secure customer checkout and automated payouts.</p>
      </div>

      <div className="grid lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2">
          <form onSubmit={handleSave} className="bg-white p-10 rounded-[10px] border border-gray-100 shadow-sm space-y-10">
            <div className="space-y-8">
              {/* PayPal Header Toggle */}
              <div className="flex items-center justify-between p-6 bg-orange-50/30 rounded-2xl border border-orange-100">
                <div className="flex items-center gap-4">
                  <div className="h-12 w-12 rounded-xl bg-primary text-white flex items-center justify-center shadow-lg shadow-orange-100">
                    <Wallet className="h-6 w-6" />
                  </div>
                  <div>
                    <h4 className="font-extrabold text-gray-900">PayPal Express Checkout</h4>
                    <p className="text-xs text-primary font-bold mt-0.5">Primary Gateway</p>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <div className="flex bg-gray-100 p-1 rounded-lg border border-gray-200">
                    <button
                      type="button"
                      onClick={() => setSettings({...settings, paypalMode: 'sandbox'})}
                      className={cn(
                        "px-3 py-1.5 rounded-md text-[10px] font-black uppercase tracking-widest transition-all",
                        settings.paypalMode === 'sandbox' 
                          ? "bg-white text-orange-600 shadow-sm" 
                          : "text-gray-400 hover:text-gray-600"
                      )}
                    >
                      Sandbox
                    </button>
                    <button
                      type="button"
                      onClick={() => setSettings({...settings, paypalMode: 'live'})}
                      className={cn(
                        "px-3 py-1.5 rounded-md text-[10px] font-black uppercase tracking-widest transition-all",
                        settings.paypalMode === 'live' 
                          ? "bg-white text-primary shadow-sm" 
                          : "text-gray-400 hover:text-gray-600"
                      )}
                    >
                      Live
                    </button>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer group">
                    <input 
                      type="checkbox" 
                      checked={settings.isPaypalEnabled}
                      onChange={e => setSettings({...settings, isPaypalEnabled: e.target.checked})}
                      className="sr-only peer" 
                    />
                    <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[4px] after:left-[4px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
              </div>

              {/* Client ID Section */}
              <div className={cn("space-y-6 transition-all duration-500", !settings.isPaypalEnabled && "opacity-40 grayscale pointer-events-none")}>
                {settings.paypalMode === 'live' ? (
                  <div className="space-y-4 animate-in fade-in slide-in-from-top-2">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-primary tracking-widest uppercase flex items-center gap-1.5">
                        <div className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse" />
                        Live PayPal Client ID
                      </label>
                      <div className="relative group">
                        <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                          <CreditCard className="h-4 w-4 text-gray-300 group-focus-within:text-orange-500 transition-colors" />
                        </div>
                        <input 
                          type="text"
                          placeholder="Enter your Production Client ID"
                          value={settings.paypalClientId}
                          onChange={e => setSettings({...settings, paypalClientId: e.target.value})}
                          className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 pl-12 focus:border-orange-500 focus:bg-white focus:outline-none transition-all font-mono text-sm tracking-tight"
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-gray-400 tracking-widest uppercase">Live Client Secret (Optional)</label>
                      <input 
                        type="password"
                        placeholder="Required for some advanced features"
                        value={settings.paypalSecret || ''}
                        onChange={e => setSettings({...settings, paypalSecret: e.target.value})}
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-orange-500 focus:bg-white focus:outline-none transition-all font-mono text-sm tracking-tight"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4 animate-in fade-in slide-in-from-top-2">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-orange-600 tracking-widest uppercase flex items-center gap-1.5">
                        <div className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                        Sandbox PayPal Client ID
                      </label>
                      <div className="relative group">
                        <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                          <Icons.Terminal className="h-4 w-4 text-gray-300 group-focus-within:text-orange-500 transition-colors" />
                        </div>
                        <input 
                          type="text"
                          placeholder="Enter your Sandbox Client ID"
                          value={settings.paypalSandboxClientId || ''}
                          onChange={e => setSettings({...settings, paypalSandboxClientId: e.target.value})}
                          className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 pl-12 focus:border-orange-500 focus:bg-white focus:outline-none transition-all font-mono text-sm tracking-tight"
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-gray-400 tracking-widest uppercase">Sandbox Client Secret (Optional)</label>
                      <input 
                        type="password"
                        placeholder="Enter your Sandbox Client Secret"
                        value={settings.paypalSandboxSecret || ''}
                        onChange={e => setSettings({...settings, paypalSandboxSecret: e.target.value})}
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-orange-500 focus:bg-white focus:outline-none transition-all font-mono text-sm tracking-tight"
                      />
                    </div>
                  </div>
                )}
                
                <div className="bg-gray-50 p-4 rounded-xl flex gap-3 text-gray-400">
                  <Info className="h-4 w-4 shrink-0 text-primary mt-0.5" />
                  <p className="text-[10px] leading-relaxed font-medium capitalize">
                    {settings.paypalMode === 'live' ? (
                      <>Retrieve your <span className="text-gray-900 font-bold">Live Credentials</span> from the <a href="https://developer.paypal.com/dashboard/applications/live" target="_blank" className="text-primary underline font-black">Production Dashboard</a>.</>
                    ) : (
                      <>
                        Test transactions using your <span className="text-gray-900 font-bold">Sandbox Credentials</span>. 
                        <br />
                        <span className="text-orange-600 font-black mt-1 block">Important: Log in with a "Personal" buyer account from <a href="https://developer.paypal.com/dashboard/accounts" target="_blank" className="underline">PayPal Accounts</a>. You cannot pay using your Business/Merchant account.</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              {/* Advanced CC Toggle */}
              <div className={cn("pt-6 border-t border-gray-50 transition-all duration-500", !settings.isPaypalEnabled && "opacity-0 invisible h-0 overflow-hidden")}>
                <label className="flex items-center gap-4 cursor-pointer group p-4 hover:bg-gray-50 rounded-xl transition-all">
                  <div className={cn(
                    "h-6 w-6 rounded border-2 flex items-center justify-center transition-all",
                    settings.creditCardEnabled ? "bg-primary border-primary text-white" : "border-gray-200"
                  )}>
                    {settings.creditCardEnabled && <Check className="h-4 w-4" />}
                  </div>
                  <input 
                    type="checkbox"
                    checked={settings.creditCardEnabled}
                    onChange={e => setSettings({...settings, creditCardEnabled: e.target.checked})}
                    className="hidden"
                  />
                  <div>
                    <span className="text-sm font-black text-gray-900 group-hover:text-primary transition-colors">Direct Card Entry</span>
                    <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tighter">Allow customers to pay via card without leaving checkout</p>
                  </div>
                </label>
              </div>

              {/* Bank Transfer Settings */}
              <div className="pt-8 border-t border-gray-50 space-y-6">
                <div>
                  <h4 className="text-sm font-black text-gray-900 flex items-center gap-2">
                    <Database className="h-4 w-4 text-secondary" /> Manual Bank Transfer Details
                  </h4>
                  <p className="text-[10px] text-gray-400 font-medium">These details will be shown to customers who choose manual bank transfer.</p>
                </div>

                <div className="grid md:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-gray-500 uppercase tracking-widest">Bank Name</label>
                    <input 
                      type="text"
                      placeholder="e.g. Bank Central Asia (BCA)"
                      value={settings.bankName || ''}
                      onChange={e => setSettings({...settings, bankName: e.target.value})}
                      className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold text-sm"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-gray-400 tracking-widest uppercase">Account Number</label>
                    <input 
                      type="text"
                      placeholder="e.g. 1234567890"
                      value={settings.accountNumber || ''}
                      onChange={e => setSettings({...settings, accountNumber: e.target.value})}
                      className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold text-sm"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-gray-400 tracking-widest uppercase">SWIFT Code</label>
                    <input 
                      type="text"
                      placeholder="e.g. BCACIDJA"
                      value={settings.swiftCode || ''}
                      onChange={e => setSettings({...settings, swiftCode: e.target.value})}
                      className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold text-sm"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 tracking-widest uppercase">Account Holder Name</label>
                  <input 
                    type="text"
                    placeholder="e.g. PT Bali Adventours"
                    value={settings.accountHolder || ''}
                    onChange={e => setSettings({...settings, accountHolder: e.target.value})}
                    className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold text-sm"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 tracking-widest uppercase">Payment Instructions</label>
                  <textarea 
                    rows={3}
                    placeholder="e.g. Please include your Booking ID as the reference number."
                    value={settings.bankInstructions || ''}
                    onChange={e => setSettings({...settings, bankInstructions: e.target.value})}
                    className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold text-sm"
                  />
                </div>
              </div>

              {/* Pay on Arrival Settings */}
              <div className="pt-8 border-t border-gray-50 space-y-6">
                <div className="flex items-center justify-between p-6 bg-brand-soft/40 rounded-xl border border-brand-border">
                  <div className="flex items-center gap-4">
                    <div className="h-12 w-12 rounded-xl bg-primary text-white flex items-center justify-center shadow-xs">
                      <DollarSign className="h-6 w-6" />
                    </div>
                    <div>
                      <h4 className="font-bold text-gray-900">Pay on Arrival (Cash)</h4>
                      <p className="text-xs text-primary font-semibold mt-0.5">Toggle cash payment availability at checkout</p>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer group">
                    <input 
                      type="checkbox" 
                      checked={settings.isPayOnArrivalEnabled ?? true}
                      onChange={e => setSettings({...settings, isPayOnArrivalEnabled: e.target.checked})}
                      className="sr-only peer" 
                    />
                    <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[4px] after:left-[4px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
                  </label>
                </div>
              </div>
            </div>

            <button 
              type="submit"
              className="w-full bg-primary text-white py-4 rounded-[10px] font-semibold text-sm tracking-wide shadow-xs hover:bg-primary-hover transition-colors flex items-center justify-center gap-3 cursor-pointer"
            >
              <Save className="h-4 w-4" /> Save Global Configuration
            </button>
          </form>
        </div>

        <div className="space-y-6">
          <div className="bg-brand-soft border border-brand-border rounded-[10px] p-8 text-slate-900 relative overflow-hidden">
            <h4 className="text-lg font-bold mb-3 flex items-center gap-2 relative z-10 text-primary-hover">
              <Star className="h-5 w-5 text-brand-amber fill-current" /> Security Note
            </h4>
            <p className="text-sm text-slate-600 leading-relaxed font-medium relative z-10">
              Clients never store sensitive payment data. We strictly use modern redirect or component-based methods ensuring 
              <span className="text-slate-900 font-bold ml-1">PCI-DSS compliance</span> at all times.
            </p>
          </div>

          <div className="rounded-[10px] border border-gray-100 p-8 space-y-4">
            <h4 className="text-xs font-black text-gray-900 tracking-widest uppercase">Transaction Preview</h4>
            <div className="p-4 rounded-xl bg-gray-50 space-y-2">
              <div className="flex justify-between text-[10px] font-bold text-gray-400">
                <span>Fee (2.9% + $0.30)</span>
                <span>-$3.20</span>
              </div>
              <div className="flex justify-between text-xs font-black text-primary border-t border-gray-100 pt-2">
                <span>Next Payout Deposit</span>
                <span>$96.80</span>
              </div>
            </div>
            <p className="text-[9px] text-gray-400">Estimated for a $100.00 booking through PayPal Express.</p>
          </div>
        </div>
      </div>
    </div>
  );
};

const UrgencyPointManager = ({
  items,
  currentUserProfile,
  onRequestDelete,
}: {
  items: UrgencyPoint[];
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}) => {
  const [isAdding, setIsAdding] = useState(false);
  const [formData, setFormData] = useState<Partial<UrgencyPoint>>({ 
    title: '', 
    description: '',
    icon: 'ShieldCheck'
  });

  const icons = [
    { name: 'ShieldCheck', icon: ShieldCheck },
    { name: 'Calendar', icon: CalendarIcon },
    { name: 'Info', icon: Info },
    { name: 'CreditCard', icon: CreditCard },
    { name: 'Clock', icon: Clock },
    { name: 'MapPin', icon: MapPin },
    { name: 'CheckCircle', icon: CheckCircle },
    { name: 'MessageSquare', icon: MessageSquare }
  ];

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!formData.title?.trim()) return;
    try {
      const added = await addDoc(collection(db, 'urgencyPoints'), formData);
      logSystemEvent({
        category: 'catalog',
        action: 'Urgency Point Created',
        entityType: 'urgencyPoints',
        entityId: added.id,
        summary: `Created urgency point "${formData.title}"`,
        actorProfile: currentUserProfile,
      });
      setFormData({ title: '', description: '', icon: 'ShieldCheck' });
      setIsAdding(false);
      alert("Success: Urgency Point created!");
    } catch (error) {
      console.error("Error saving Urgency Point", error);
    }
  };

  const handleDelete = async (id: string) => {
    const pt = items.find((i) => i.id === id);
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
      onRequestDelete({
        targetCollection: 'urgencyPoints',
        targetId: id,
        targetLabel: `Urgency Point: ${pt?.title || id}`,
      });
      return;
    }
    if (confirm(`Delete this Urgency Point?`)) {
      await deleteDoc(doc(db, 'urgencyPoints', id));
      logSystemEvent({
        category: 'catalog',
        action: 'Urgency Point Deleted',
        entityType: 'urgencyPoints',
        entityId: id,
        summary: `Deleted urgency point "${pt?.title || id}"`,
        actorProfile: currentUserProfile,
        severity: 'warning',
      });
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Urgency Points</h2>
          <p className="text-gray-500 font-medium text-sm">Key trust features and urgency highlights shown on tour pages.</p>
        </div>
        <button 
          onClick={() => setIsAdding(true)}
          className="bg-primary text-white px-6 py-3 rounded-[10px] font-bold text-sm flex items-center gap-2 shadow-lg shadow-orange-200 active:scale-95 transition-all"
        >
          <Plus className="h-4 w-4" /> Add New Point
        </button>
      </div>

      {isAdding && (
        <form onSubmit={handleCreate} className="bg-white p-8 rounded-[10px] border border-gray-100 space-y-6 motion-safe:animate-in motion-safe:slide-in-from-top-4 shadow-sm">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Feature Title</label>
              <input 
                required 
                value={formData.title} 
                onChange={e => setFormData({ ...formData, title: e.target.value })} 
                className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold" 
                placeholder="e.g. Free Cancellation"
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Short Description</label>
              <input 
                value={formData.description} 
                onChange={e => setFormData({ ...formData, description: e.target.value })} 
                className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold" 
                placeholder="e.g. Up to 24 hours before"
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Visual Icon</label>
              <div className="flex flex-wrap gap-2">
                {icons.map(ic => (
                  <button 
                    key={ic.name}
                    type="button"
                    onClick={() => setFormData({ ...formData, icon: ic.name })}
                    className={cn(
                      "p-3 rounded-xl border-2 transition-all",
                      formData.icon === ic.name ? "bg-primary text-white border-primary shadow-lg shadow-orange-100" : "bg-white text-gray-400 border-gray-50 hover:border-orange-200"
                    )}
                  >
                    <ic.icon className="h-5 w-5" />
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-3 pt-6 border-t border-gray-50">
            <button type="button" onClick={() => setIsAdding(false)} className="px-6 py-3 font-bold text-gray-400 text-sm">Cancel</button>
            <button type="submit" className="bg-primary text-white px-10 py-4 rounded-xl font-bold text-sm tracking-wide shadow-xl active:scale-95 transition-all">Save Urgency Point</button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map(item => {
          const IconComp = icons.find(ic => ic.name === item.icon)?.icon || ShieldCheck;
          return (
            <div key={item.id} className="bg-white p-6 rounded-[10px] border border-gray-100 shadow-sm flex items-start justify-between group hover:border-primary transition-all">
              <div className="flex gap-4">
                <div className="h-12 w-12 bg-orange-50 rounded-xl flex items-center justify-center text-primary shrink-0 transition-transform group-hover:scale-110">
                  <IconComp className="h-6 w-6" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-bold text-gray-900 tracking-tight text-lg mb-1 truncate">{item.title}</h3>
                  <p className="text-gray-500 text-xs font-medium leading-relaxed">{item.description}</p>
                </div>
              </div>
              <button 
                onClick={() => handleDelete(item.id)} 
                className="p-2 text-gray-300 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100 shrink-0"
              >
                <Trash2 className="h-5 w-5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const AddOnManager = ({
  items,
  currentUserProfile,
  onRequestDelete,
}: {
  items: AddOn[];
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}) => {
  const [isAdding, setIsAdding] = useState(false);
  const [formData, setFormData] = useState<Partial<AddOn>>({ name: '', description: '', price: 0, unit: 'per person' });

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!formData.name?.trim()) return;
    try {
      const added = await addDoc(collection(db, 'globalAddOns'), { ...formData, price: Number(formData.price) });
      logSystemEvent({
        category: 'catalog',
        action: 'Global Add-On Created',
        entityType: 'globalAddOns',
        entityId: added.id,
        summary: `Created global add-on "${formData.name}"`,
        actorProfile: currentUserProfile,
      });
      setFormData({ name: '', description: '', price: 0, unit: 'per person' });
      setIsAdding(false);
      alert("Success: Add-on created!");
    } catch (error) {
      console.error("Error saving Add-on", error);
      alert("Error: Failed to save Add-on. Check permissions.");
    }
  };

  const handleDelete = async (id: string) => {
    const addon = items.find((i) => i.id === id);
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
      onRequestDelete({
        targetCollection: 'globalAddOns',
        targetId: id,
        targetLabel: `Add-On: ${addon?.name || id}`,
      });
      return;
    }
    if (confirm(`Delete this Add-on?`)) {
      await deleteDoc(doc(db, 'globalAddOns', id));
      logSystemEvent({
        category: 'catalog',
        action: 'Global Add-On Deleted',
        entityType: 'globalAddOns',
        entityId: id,
        summary: `Deleted global add-on "${addon?.name || id}"`,
        actorProfile: currentUserProfile,
        severity: 'warning',
      });
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Global Add-ons</h2>
          <p className="text-gray-500 font-medium">Create add-ons once and pick them for any tour.</p>
        </div>
        <button 
          onClick={() => setIsAdding(true)}
          className="bg-primary text-white px-6 py-3 rounded-[10px] font-bold text-sm tracking-wide flex items-center gap-2 shadow-lg shadow-orange-200"
        >
          <Plus className="h-4 w-4" /> Add New Add-on
        </button>
      </div>

      {isAdding && (
        <form onSubmit={handleCreate} className="bg-white p-8 rounded-[10px] border-2 border-primary border-dashed space-y-4 motion-safe:animate-in motion-safe:slide-in-from-top-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div className="md:col-span-2 space-y-2">
              <label className="text-xs font-semibold text-gray-500">Add-on Name</label>
              <input 
                required
                placeholder="e.g. Airport Transfer"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400">Price ($)</label>
              <input 
                required
                type="number"
                value={formData.price}
                onChange={e => setFormData({ ...formData, price: Number(e.target.value) })}
                className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-black text-gray-400">Unit</label>
              <select 
                value={formData.unit}
                onChange={e => setFormData({ ...formData, unit: e.target.value as any })}
                className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none bg-white font-bold"
              >
                <option value="per person">Per Person</option>
                <option value="per booking">Per Booking</option>
              </select>
            </div>
          </div>
          
          <div className="space-y-2">
            <label className="text-[10px] font-black text-gray-400">Description</label>
            <textarea 
              placeholder="Detailed description of the service..."
              value={formData.description}
              onChange={e => setFormData({ ...formData, description: e.target.value })}
              className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
              rows={3}
            />
          </div>

          <div className="flex justify-end gap-3 mt-4">
             <button type="button" onClick={() => setIsAdding(false)} className="text-gray-400 font-bold px-4">Cancel</button>
             <button type="submit" className="bg-primary text-white px-10 py-4 rounded-[10px] font-bold text-sm tracking-wide shadow-xl">Create Add-on</button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map(item => (
          <div key={item.id} className="bg-white p-6 rounded-[10px] border border-gray-100 shadow-sm flex flex-col gap-4 group hover:border-primary transition-all">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 bg-orange-50 rounded-[10px] flex items-center justify-center text-primary">
                  <PlusCircle className="h-5 w-5" />
                </div>
                <div>
                  <span className="font-extrabold text-gray-900 tracking-tight block">{item.name}</span>
                  <span className="text-[10px] font-black text-primary">{formatPrice(item.price)} / {item.unit}</span>
                </div>
              </div>
              <button 
                onClick={() => handleDelete(item.id)}
                className="p-2 text-gray-300 hover:text-red-600 transition-colors opacity-0 group-hover:opacity-100"
              >
                <Trash2 className="h-5 w-5" />
              </button>
            </div>
            {item.description && (
              <p className="text-xs text-gray-500 font-medium border-t border-gray-50 pt-3">{item.description}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

const TransportOptionManager = ({
  items,
  currentUserProfile,
  onRequestDelete,
}: {
  items: TransportOption[];
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}) => {
  const [isAdding, setIsAdding] = useState(false);
  const [formData, setFormData] = useState<Partial<TransportOption>>({
    name: '',
    type: 'meet',
    carType: '',
    price: 0,
    priceType: 'per_person',
    description: '',
    maxCapacity: undefined
  });

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!formData.name?.trim()) return;
    try {
      const added = await addDoc(collection(db, 'globalTransports'), {
        ...formData,
        price: Number(formData.price),
        maxCapacity: formData.maxCapacity ? Number(formData.maxCapacity) : null
      });
      logSystemEvent({
        category: 'catalog',
        action: 'Global Transport Created',
        entityType: 'globalTransports',
        entityId: added.id,
        summary: `Created transport option "${formData.name}"`,
        actorProfile: currentUserProfile,
      });
      setFormData({
        name: '',
        type: 'meet',
        carType: '',
        price: 0,
        priceType: 'per_person',
        description: '',
        maxCapacity: undefined
      });
      setIsAdding(false);
      alert("Success: Transport Option created!");
    } catch (error) {
      console.error("Error saving Transport Option", error);
      alert("Error: Failed to save Transport Option.");
    }
  };

  const handleDelete = async (id: string) => {
    const tr = items.find((i) => i.id === id);
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && onRequestDelete) {
      onRequestDelete({
        targetCollection: 'globalTransports',
        targetId: id,
        targetLabel: `Transport Option: ${tr?.name || id}`,
      });
      return;
    }
    if (confirm(`Delete this Transport Option?`)) {
      try {
        await deleteDoc(doc(db, 'globalTransports', id));
        logSystemEvent({
          category: 'catalog',
          action: 'Global Transport Deleted',
          entityType: 'globalTransports',
          entityId: id,
          summary: `Deleted transport option "${tr?.name || id}"`,
          actorProfile: currentUserProfile,
          severity: 'warning',
        });
      } catch (error) {
        console.error("Error deleting Transport Option", error);
      }
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Global Transports</h2>
          <p className="text-gray-500 font-medium">Create transfer and pickup options to link with your tours.</p>
        </div>
        <button 
          onClick={() => setIsAdding(true)}
          className="bg-primary text-white px-6 py-3 rounded-[10px] font-bold text-sm tracking-wide flex items-center gap-2 shadow-lg shadow-orange-200"
        >
          <Plus className="h-4 w-4" /> Add New Option
        </button>
      </div>

      {isAdding && (
        <form onSubmit={handleCreate} className="bg-white p-8 rounded-[10px] border-2 border-primary border-dashed space-y-6 motion-safe:animate-in motion-safe:slide-in-from-top-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Option Name</label>
              <input 
                required
                placeholder="e.g. SHARED TRANSFER (Toyota Commuter)"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
              />
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold text-gray-500">Transfer Type</label>
              <select 
                value={formData.type}
                onChange={e => {
                  const val = e.target.value as any;
                  setFormData({ 
                    ...formData, 
                    type: val,
                    price: val === 'meet' ? 0 : formData.price 
                  });
                }}
                className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none bg-white font-bold"
              >
                <option value="meet">Meet on location</option>
                <option value="shared">Shared transfer</option>
                <option value="private">Private transfer</option>
              </select>
            </div>
          </div>

          {formData.type !== 'meet' && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-6 animate-in fade-in duration-200">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-gray-500">Type of Car / Vehicle</label>
                <input 
                  placeholder="e.g. SUV, Luxury Coach, Mini-bus"
                  value={formData.carType}
                  onChange={e => setFormData({ ...formData, carType: e.target.value })}
                  className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
                />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold text-gray-500">Max Capacity (pax)</label>
                <input 
                  type="number"
                  placeholder="e.g. 5, 10, 40"
                  value={formData.maxCapacity || ''}
                  onChange={e => setFormData({ ...formData, maxCapacity: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
                />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold text-gray-500">Price ($)</label>
                <input 
                  required
                  type="number"
                  value={formData.price}
                  onChange={e => setFormData({ ...formData, price: Number(e.target.value) })}
                  className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
                />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold text-gray-500">Pricing Basis</label>
                <select 
                  value={formData.priceType}
                  onChange={e => setFormData({ ...formData, priceType: e.target.value as any })}
                  className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none bg-white font-bold"
                >
                  <option value="per_person">Per Person</option>
                  <option value="per_car">Per Vehicle/Car</option>
                </select>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <label className="text-xs font-semibold text-gray-500">Description</label>
            <textarea 
              placeholder="e.g. Comfortable air-conditioned pickup from major city hotels."
              value={formData.description}
              onChange={e => setFormData({ ...formData, description: e.target.value })}
              className="w-full rounded-[10px] border-2 border-gray-100 p-4 focus:border-primary focus:outline-none transition-all"
              rows={3}
            />
          </div>

          <div className="flex justify-end gap-3 mt-4">
             <button type="button" onClick={() => setIsAdding(false)} className="text-gray-400 font-bold px-4">Cancel</button>
             <button type="submit" className="bg-primary text-white px-10 py-4 rounded-[10px] font-bold text-sm tracking-wide shadow-xl">Create Option</button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map(item => (
          <div key={item.id} className="bg-white p-6 rounded-[10px] border border-gray-100 shadow-sm flex flex-col justify-between gap-4 group hover:border-primary transition-all">
            <div>
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 bg-orange-50 rounded-[10px] flex items-center justify-center text-primary">
                    <Car className="h-5 w-5" />
                  </div>
                  <div>
                    <span className="font-extrabold text-gray-900 tracking-tight block leading-snug">{item.name}</span>
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mt-0.5">
                      Type: {item.type === 'meet' ? 'Meet on Location' : item.type === 'shared' ? 'Shared Transfer' : 'Private Transfer'}
                    </span>
                  </div>
                </div>
                <button 
                  onClick={() => handleDelete(item.id)}
                  className="p-2 text-gray-300 hover:text-red-600 transition-colors opacity-0 group-hover:opacity-100"
                >
                  <Trash2 className="h-5 w-5" />
                </button>
              </div>

              {(item.carType || (item.maxCapacity !== undefined && item.maxCapacity !== null)) && (
                <div className="mt-3 text-xs font-semibold text-gray-500 flex flex-wrap gap-x-4 gap-y-1">
                  {item.carType && (
                    <span>Vehicle: <span className="font-extrabold text-gray-700">{item.carType}</span></span>
                  )}
                  {item.maxCapacity !== undefined && item.maxCapacity !== null && (
                    <span>Max Capacity: <span className="font-extrabold text-gray-700">{item.maxCapacity} pax</span></span>
                  )}
                </div>
              )}

              {item.description && (
                <p className="text-xs text-gray-500 font-medium border-t border-gray-50 pt-3 mt-3">{item.description}</p>
              )}
            </div>

            <div className="border-t border-gray-50 pt-3 flex items-center justify-between">
              <span className="text-xs font-bold text-gray-400 uppercase">Rate</span>
              <span className="text-sm font-black text-primary">
                {item.type === 'meet' ? 'Free' : `${formatPrice(item.price)} / ${item.priceType === 'per_person' ? 'person' : 'vehicle'}`}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

// Backup, Restore & Boss-only Database Reset moved to src/components/Admin/DatabaseBackupResetManager.tsx

const CommunicationManager = () => {
  const [settings, setSettings] = useState<CommunicationSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{success: boolean, message: string} | null>(null);
  const [testEmailLoading, setTestEmailLoading] = useState(false);
  const [testEmailStatus, setTestEmailStatus] = useState<{success: boolean, message: string} | null>(null);
  const [testWhatsAppLoading, setTestWhatsAppLoading] = useState(false);
  const [testWhatsAppStatus, setTestWhatsAppStatus] = useState<{success: boolean, message: string} | null>(null);

  // WABA Custom Tester State
  const [wabaTestPhone, setWabaTestPhone] = useState('');
  const [wabaTestMode, setWabaTestMode] = useState<'template' | 'text'>('template');
  const [wabaTestTemplateName, setWabaTestTemplateName] = useState('');
  const [wabaTestLanguage, setWabaTestLanguage] = useState('id');
  const [wabaTestBody, setWabaTestBody] = useState('This is a custom test message sent from the Bali AdvenTours admin panel playground.');

  // WhatsApp Session Management
  const [waSessionStatus, setWaSessionStatus] = useState<any>(null);
  const [waSessionLoading, setWaSessionLoading] = useState(false);
  const [waQrCode, setWaQrCode] = useState<string | null>(null);
  const [waActionMessage, setWaActionMessage] = useState<string | null>(null);

  // Email Diagnostic Logs
  const [diagnosticLogs, setDiagnosticLogs] = useState<any[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const fetchDiagnosticLogs = async () => {
    setLogsLoading(true);
    try {
      const q = query(collection(db, 'email_logs'), orderBy('createdAt', 'desc'));
      const logSnap = await getDocs(q);
      const logs = logSnap.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      setDiagnosticLogs(logs.slice(0, 25)); // Use slice for safe client-side paging limit
    } catch (err) {
      console.error("Error fetching logs:", err);
    } finally {
      setLogsLoading(false);
    }
  };

  const MERGE_TAGS = [
    { tag: '{{customerName}}', description: 'Full name of the customer' },
    { tag: '{{tourTitle}}', description: 'Name of the tour booked' },
    { tag: '{{bookingId}}', description: 'Unique booking reference ID' },
    { tag: '{{date}}', description: 'Date of the tour' },
    { tag: '{{time}}', description: 'Time or time slot of the tour' },
    { tag: '{{guests}}', description: 'Number of guests (Adults + Children)' },
    { tag: '{{totalAmount}}', description: 'Total price of the booking' },
    { tag: '{{paymentMethod}}', description: 'The payment method used' },
    { tag: '{{pickupAddress}}', description: 'Pickup location address' },
    { tag: '{{status}}', description: 'Current status of the booking' },
    { tag: '{{paymentInstructions}}', description: 'Bank details (only for pending email)' },
    { tag: '{{supportPhone}}', description: 'Your company support phone' },
    { tag: '{{whatsappLink}}', description: 'Direct link to chat with support' },
    { tag: '{{guideName}}', description: "Assigned guide's name" },
    { tag: '{{guideWhatsapp}}', description: "Assigned guide's WhatsApp number" },
    { tag: '{{bookingDate}}', description: 'The date of the tour' },
    { tag: '{{customer_name}}', description: 'Full name of the customer' },
    { tag: '{{tour_title}}', description: 'Name of the tour booked' },
    { tag: '{{booking_date}}', description: 'The date of the tour' },
    { tag: '{{guide_name}}', description: "Assigned guide's name" },
    { tag: '{{guide_whatsapp}}', description: "Assigned guide's WhatsApp number" },
  ];

  const handleWhatsAppTemplateChange = (type: keyof CommunicationSettings['whatsappTemplates'], field: 'message' | 'enabled', value: any) => {
    if (!settings) return;
    setSettings({
      ...settings,
      whatsappTemplates: {
        ...settings.whatsappTemplates,
        [type]: {
          ...settings.whatsappTemplates[type],
          [field]: value
        }
      }
    });
  };

  const handleSendTestWhatsApp = async () => {
    if (!settings) return;
    if (!settings.adminNotificationPhone) {
      setTestWhatsAppStatus({ success: false, message: 'Please set an Admin Notification Phone number first in the fields below.' });
      return;
    }
    setTestWhatsAppLoading(true);
    setTestWhatsAppStatus(null);
    try {
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      const currentProvider = settings.whatsappProvider || 'openwa';
      
      const bodyData: any = {
        receiver: settings.adminNotificationPhone,
        customMessage: `*WhatsApp Test Message*\n\nThis is a diagnostic connection test notification from your Bali AdvenTours admin panel.\n\nProvider: ${currentProvider.toUpperCase()}\nTime: ${new Date().toLocaleString()}`,
        type: 'test',
        provider: currentProvider,
      };

      if (currentProvider === 'waba') {
        bodyData.wabaAccessToken = settings.wabaAccessToken;
        bodyData.wabaPhoneNumberId = settings.wabaPhoneNumberId;
        bodyData.wabaTemplateName = settings.wabaTemplateName;
        bodyData.wabaLanguageCode = settings.wabaLanguageCode || 'en';
      } else {
        bodyData.token = settings.openwaApiKey;
        bodyData.baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
        bodyData.sessionId = settings.openwaSessionId;
      }

      const response = await fetch('/api/send-whatsapp', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
        },
        body: JSON.stringify(bodyData)
      });
      
      const data = await response.json();
      if (response.ok && data.success) {
        setTestWhatsAppStatus({ 
          success: true, 
          message: `Test message successfully sent via ${currentProvider.toUpperCase()}! Please check your phone for the receipt.` 
        });
      } else {
        let errorMsg = data.error || 'Failed to send WhatsApp message.';
        // Clean up HTML error messages from nginx or other proxies
        if (errorMsg.includes('<html') || errorMsg.includes('<!DOCTYPE')) {
          errorMsg = 'Received an HTML error page. This usually means the API Base URL is incorrect or the endpoint does not exist (404/405).';
        }
        setTestWhatsAppStatus({ success: false, message: errorMsg });
      }
    } catch (error: any) {
      setTestWhatsAppStatus({ success: false, message: error.message || 'An unexpected error occurred.' });
    } finally {
      setTestWhatsAppLoading(false);
    }
  };

  const handleSendWabaPlayground = async () => {
    if (!settings) return;
    const phoneToUse = wabaTestPhone.trim() || settings.adminNotificationPhone;
    if (!phoneToUse) {
      setTestWhatsAppStatus({ success: false, message: 'Please specify a recipient phone number first.' });
      return;
    }
    setTestWhatsAppLoading(true);
    setTestWhatsAppStatus(null);
    try {
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      
      const bodyData: any = {
        receiver: phoneToUse,
        type: 'custom_waba_test',
        provider: 'waba',
        wabaAccessToken: settings.wabaAccessToken,
        wabaPhoneNumberId: settings.wabaPhoneNumberId,
        customMessage: wabaTestBody.trim()
      };

      if (wabaTestMode === 'template') {
        bodyData.wabaTemplateName = wabaTestTemplateName.trim() || settings.wabaTemplateName || 'booking_confirmation';
        bodyData.wabaLanguageCode = wabaTestLanguage.trim() || settings.wabaLanguageCode || 'id';
      }

      const response = await fetch('/api/send-whatsapp', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
        },
        body: JSON.stringify(bodyData)
      });
      
      const data = await response.json();
      if (response.ok && data.success) {
        setTestWhatsAppStatus({ 
          success: true, 
          message: `WABA test message successfully sent to ${phoneToUse}! Mode: ${wabaTestMode.toUpperCase()}.` 
        });
      } else {
        setTestWhatsAppStatus({ success: false, message: data.error || 'WABA test message failed to send.' });
      }
    } catch (error: any) {
      setTestWhatsAppStatus({ success: false, message: error.message || 'An unexpected error occurred.' });
    } finally {
      setTestWhatsAppLoading(false);
    }
  };

  const handleFetchWhatsAppQR = async () => {
    try {
      const user = auth.currentUser;
      const idToken = user ? await user.getIdToken() : '';
      const res = await fetch('/api/whatsapp-qr', {
        headers: {
          'Authorization': `Bearer ${idToken}`
        }
      });
      const data = await res.json();
      if (data.success && data.data?.qrCode) {
        setWaQrCode(data.data.qrCode);
      } else if (data.error) {
        console.warn('QR code fetch failed:', data.error);
      }
    } catch (err) {
      console.error('Failed to fetch QR:', err);
    }
  };

  const handleCheckWhatsAppStatus = async () => {
    setWaSessionLoading(true);
    setWaActionMessage(null);
    try {
      const user = auth.currentUser;
      const idToken = user ? await user.getIdToken() : '';
      const res = await fetch('/api/whatsapp-status', {
        headers: {
          'Authorization': `Bearer ${idToken}`
        }
      });
      const data = await res.json();
      if (data.success) {
        setWaSessionStatus(data.data);
        if (data.data?.status === 'qr_ready') {
          await handleFetchWhatsAppQR();
        } else {
          setWaQrCode(null);
        }
      } else {
        setWaActionMessage(`Error: ${data.error}`);
        setWaSessionStatus({ status: 'failed', error: data.error });
      }
    } catch (err: any) {
      setWaActionMessage(`Error: ${err.message}`);
    } finally {
      setWaSessionLoading(false);
    }
  };

  const handleStartWhatsAppSession = async () => {
    setWaSessionLoading(true);
    setWaActionMessage("Starting session, please wait...");
    setWaQrCode(null);
    try {
      const user = auth.currentUser;
      const idToken = user ? await user.getIdToken() : '';
      const res = await fetch('/api/whatsapp-start', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${idToken}`
        }
      });
      const data = await res.json();
      if (data.success) {
        setWaActionMessage("Session initialization requested successfully. Checking status...");
        setTimeout(() => {
          handleCheckWhatsAppStatus();
        }, 1500);
      } else {
        setWaActionMessage(`Failed to start session: ${data.error}`);
      }
    } catch (err: any) {
      setWaActionMessage(`Error: ${err.message}`);
    } finally {
      setWaSessionLoading(false);
    }
  };

  const handleSendTestEmail = async () => {
    if (!settings) return;
    setTestEmailLoading(true);
    setTestEmailStatus(null);
    try {
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      const response = await fetch('/api/send-email', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
        },
        body: JSON.stringify({
          to: settings.adminNotificationEmail,
          subject: 'Test Email - Bali AdvenTours',
          html: `<div style="font-family: sans-serif; padding: 20px; border: 2px solid #0d9488; border-radius: 10px;">
            <h2 style="color: #0d9488;">Email Configuration Test</h2>
            <p>Success! This is a test email from your <strong>Bali AdvenTours</strong> website.</p>
            <p><strong>Provider used:</strong> ${settings.emailProvider.toUpperCase()}</p>
            <p>If you're seeing this, your transactional emails are now working correctly.</p>
            <hr />
            <small>Sent at: ${new Date().toLocaleString()}</small>
          </div>`,
          type: 'test'
        })
      });

      let data;
      const contentType = response.headers.get("content-type");
      if (contentType && contentType.indexOf("application/json") !== -1) {
        data = await response.json();
      } else {
        const text = await response.text();
        data = { success: false, error: text || 'Server returned an invalid response (500).' };
      }

      if (response.ok && data.success) {
        if (data.skipped) {
          setTestEmailStatus({ 
            success: false, 
            message: `Email was NOT sent because the active provider is configured as 'none' or 'Disabled'. Please select your provider (e.g., Mailjet, Resend, etc.), fill in the credentials, and click 'Save settings' at the bottom of the page before sending a test.`
          });
        } else {
          setTestEmailStatus({ success: true, message: 'Test email sent successfully! Please check your inbox (' + settings.adminNotificationEmail + ').' });
        }
      } else {
        // If it's a known server error string masquerading as HTML
        const displayError = data.error?.includes('A server error occurred') 
          ? 'The Vercel Server crashed while trying to load the email handler. This usually means a missing environment variable or configuration file.'
          : (data.error || 'Failed to send test email.');
          
        setTestEmailStatus({ success: false, message: displayError });
      }
    } catch (error: any) {
      setTestEmailStatus({ success: false, message: error.message || 'An unexpected error occurred.' });
    } finally {
      setTestEmailLoading(false);
    }
  };

  useEffect(() => {
    const fetchSettings = async () => {
      const docRef = doc(db, 'communicationSettings', 'global');
      const snap = await getDoc(docRef);
      
      const defaults: CommunicationSettings = {
        id: 'settings',
        emailProvider: 'none',
        senderEmail: 'booking@gorillatvadventure.com',
        senderName: 'Gorilla ATV Adventure Bookings',
        adminNotificationEmail: import.meta.env.VITE_ADMIN_EMAIL || 'baliadventours@gmail.com',
        adminNotificationPhone: '+10000000000',
        whatsappEnabled: false,
        whatsappProvider: 'openwa',
        wabaAccessToken: '',
        wabaPhoneNumberId: '',
        wabaTemplateName: '',
        wabaLanguageCode: 'id',
        wabaVerifyToken: 'baliadventours',
        whatsappTemplates: {
          booking_confirmation: {
            message: "Halo {{customerName}}, booking anda untuk {{tourTitle}} pada tanggal {{date}} telah dikonfirmasi. Booking ID: {{bookingId}}",
            enabled: true
          },
          booking_status_updated: {
            message: "Halo {{customerName}}, status booking anda {{bookingId}} telah diperbarui menjadi: {{status}}",
            enabled: true
          },
          admin_notification: {
            message: "New Booking Alert! {{customerName}} booked {{tourTitle}} for {{date}}. Total: {{totalAmount}}",
            enabled: true
          },
          guide_assigned: {
            message: "*Guide Assigned*\n\nHello {{customer_name}}, we have assigned a guide for your tour \"{{tour_title}}\" on {{booking_date}}.\n\n*Your Guide:* {{guide_name}}\n*Guide WhatsApp:* {{guide_whatsapp}}\n\nOur guide will contact you soon for pickup details. Enjoy your trip!",
            enabled: true
          }
        },
        templates: {} as any
      };

      if (snap.exists()) {
        const data = snap.data() as any;
        // Merge templates specifically to ensure new ones are added
        setSettings({ 
          ...defaults, 
          ...data,
          whatsappTemplates: {
            ...defaults.whatsappTemplates,
            ...(data.whatsappTemplates || {})
          }
        });
      } else {
        await setDoc(docRef, defaults);
        setSettings(defaults);
      }
      setLoading(false);
    };
    fetchSettings();
  }, []);

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged((user) => {
      if (user) {
        fetchDiagnosticLogs();
      }
    });
    return () => unsubscribe();
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setIsSaving(true);
    setSaveStatus(null);
    try {
      await setDoc(doc(db, 'communicationSettings', 'global'), settings);
      setSaveStatus({ success: true, message: "Settings saved successfully!" });
      setTimeout(() => setSaveStatus(null), 6000);
    } catch (err: any) {
      console.error(err);
      setSaveStatus({ success: false, message: `Error saving settings: ${err.message || err}` });
    } finally {
      setIsSaving(false);
    }
  };

  if (loading) return <div className="flex justify-center p-20"><Icons.Loader2 className="animate-spin text-primary" /></div>;
  if (!settings) return null;

  return (
    <div className="space-y-12">
      <div>
        <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Communication Settings</h2>
        <p className="text-gray-500 font-medium">Configure how you communicate with your guests via email.</p>
      </div>

      {/* Email Testing Tool (Fixed Position) */}
      <div className="bg-primary rounded-[10px] p-8 shadow-2xl shadow-primary/20 text-white relative overflow-hidden group">
        <div className="absolute top-0 right-0 p-8 opacity-10 group-hover:scale-110 transition-transform duration-700">
          <Icons.Zap className="h-48 w-48 rotate-12" />
        </div>
        
        <div className="relative flex flex-col md:flex-row items-center justify-between gap-8">
          <div className="space-y-2 max-w-xl">
             <div className="flex items-center gap-3">
                <span className="bg-white/20 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider">Diagnostic tool</span>
                <span className="h-1.5 w-1.5 bg-orange-300 rounded-full animate-pulse"></span>
             </div>
             <h3 className="text-xl sm:text-2xl font-bold tracking-tight">Email Connection Tester</h3>
             <p className="text-orange-50 text-sm font-medium">Verify your Gmail or SMTP settings instantly without making a real booking. We will send a test email to <strong>{settings.adminNotificationEmail}</strong>.</p>
          </div>
          <button 
            type="button" 
            onClick={handleSendTestEmail}
            disabled={testEmailLoading || settings.emailProvider === 'none'}
            className="bg-white text-primary px-10 py-5 rounded-2xl font-black text-sm tracking-widest uppercase shadow-xl hover:scale-105 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-3 shrink-0"
          >
            {testEmailLoading ? <Icons.Loader2 className="h-5 w-5 animate-spin" /> : <Icons.Send className="h-5 w-5" />}
            {testEmailLoading ? 'Running test...' : 'Send Test mail'}
          </button>
        </div>

        {testEmailStatus && (
           <div className={`mt-8 p-6 rounded-2xl border-2 animate-in fade-in zoom-in duration-300 ${testEmailStatus.success ? 'bg-white/10 border-white/20 text-white' : 'bg-red-500/20 border-red-500/30 text-white'}`}>
             <div className="flex items-start gap-4">
                {testEmailStatus.success ? <Icons.CheckCircle2 className="h-8 w-8 text-white shrink-0" /> : <Icons.AlertCircle className="h-8 w-8 text-white shrink-0" />}
                <div className="space-y-1">
                   <p className="text-lg font-black tracking-tight">{testEmailStatus.success ? 'System Online!' : 'Connection Refused'}</p>
                   <p className="text-sm font-medium opacity-90">{testEmailStatus.message}</p>
                   {!testEmailStatus.success && (
                      <div className="mt-4 bg-black/20 p-4 rounded-xl text-xs font-mono leading-relaxed border border-white/10">
                         <span className="font-black text-white underline mb-1 block">QUICK FIX FOR GMAIL:</span>
                         1. Ensure <a href="https://myaccount.google.com/security" target="_blank" className="underline font-bold">2-Step Verification</a> is ON.<br/>
                         2. Generate a 16-character <strong>App Password</strong>.<br/>
                         3. Use that code instead of your regular password.
                      </div>
                   )}
                </div>
             </div>
           </div>
        )}
      </div>

      {/* WhatsApp Testing Tool */}
      <div className="bg-[#075E54] rounded-[10px] p-8 shadow-2xl shadow-[#075E54]/20 text-white relative overflow-hidden group">
        <div className="absolute top-0 right-0 p-8 opacity-10 group-hover:scale-110 transition-transform duration-700">
          <Icons.Phone className="h-48 w-48 rotate-12" />
        </div>
        
        {settings.whatsappProvider === 'waba' ? (
          <div className="relative space-y-6">
            <div className="flex items-center gap-3">
              <span className="bg-white/20 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider">WABA Play Area</span>
              <span className="h-1.5 w-1.5 bg-orange-400 rounded-full animate-pulse"></span>
            </div>
            
            <div>
              <h3 className="text-xl sm:text-2xl font-bold tracking-tight">WABA Direct Dispatch Tester</h3>
              <p className="text-orange-50 text-sm font-medium mt-1">
                Trigger and monitor custom Meta WABA notifications directly. Perfect for testing templates or session-based messaging.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 bg-black/15 p-6 rounded-2xl border border-white/10 mt-4 text-left">
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase text-orange-200 tracking-wider">Recipient Phone Number</label>
                <input
                  type="text"
                  value={wabaTestPhone}
                  onChange={e => setWabaTestPhone(e.target.value)}
                  placeholder={settings.adminNotificationPhone || 'e.g. +62812345678'}
                  className="w-full rounded-xl bg-white/10 border border-white/20 px-4 py-3 text-sm focus:bg-white/15 focus:outline-none focus:border-orange-400 transition-all font-mono placeholder:text-white/30 text-white"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase text-orange-200 tracking-wider">Message Mode</label>
                <select
                  value={wabaTestMode}
                  onChange={e => setWabaTestMode(e.target.value as 'template' | 'text')}
                  className="w-full rounded-xl bg-[#075E54] border border-white/20 px-4 py-3 text-sm focus:outline-none focus:border-orange-400 transition-all text-white font-bold cursor-pointer font-sans"
                >
                  <option value="template">Template Message (Meta Approved Template)</option>
                  <option value="text">Standard Text Message (Requires Open Session)</option>
                </select>
              </div>

              {wabaTestMode === 'template' && (
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase text-orange-200 tracking-wider">Template Name</label>
                  <input
                    type="text"
                    value={wabaTestTemplateName}
                    onChange={e => setWabaTestTemplateName(e.target.value)}
                    placeholder={settings.wabaTemplateName || 'e.g. booking_confirmation'}
                    className="w-full rounded-xl bg-white/10 border border-white/20 px-4 py-3 text-sm focus:bg-white/15 focus:outline-none focus:border-orange-400 transition-all font-mono placeholder:text-white/30 text-white"
                  />
                </div>
              )}

              {wabaTestMode === 'template' && (
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase text-orange-200 tracking-wider">Template Language Code</label>
                  <input
                    type="text"
                    value={wabaTestLanguage}
                    onChange={e => setWabaTestLanguage(e.target.value)}
                    placeholder={settings.wabaLanguageCode || 'id'}
                    className="w-full rounded-xl bg-white/10 border border-white/20 px-4 py-3 text-sm focus:bg-white/15 focus:outline-none focus:border-orange-400 transition-all font-mono placeholder:text-white/30 text-white"
                  />
                </div>
              )}

              <div className="col-span-full space-y-2">
                <label className="text-[10px] font-black uppercase text-orange-200 tracking-wider">
                  {wabaTestMode === 'template' 
                    ? 'Template Parameters (Body Variable 1)' 
                    : 'Standard Message Text'}
                </label>
                <textarea
                  rows={3}
                  value={wabaTestBody}
                  onChange={e => setWabaTestBody(e.target.value)}
                  placeholder="Enter the body message or the template custom string..."
                  className="w-full rounded-xl bg-white/10 border border-white/20 px-4 py-3 text-sm focus:bg-white/15 focus:outline-none focus:border-orange-400 transition-all placeholder:text-white/30 text-white"
                />
                <p className="text-[10px] text-orange-200/70 font-medium">
                  {wabaTestMode === 'template' 
                    ? 'Note: Meta approved templates usually expect dynamic parameters. We will map this message to {{1}}.' 
                    : 'Note: Meta requires that standard text messages be sent only when there is an active customer-initiated chat window open within 24 hours.'}
                </p>
              </div>
            </div>

            <div className="flex justify-end mt-4">
              <button
                type="button"
                onClick={handleSendWabaPlayground}
                disabled={testWhatsAppLoading || !settings.whatsappEnabled}
                className="bg-white text-[#075E54] px-10 py-4 rounded-2xl font-black text-sm tracking-widest uppercase shadow-xl hover:scale-105 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-3 cursor-pointer"
              >
                {testWhatsAppLoading ? <Icons.Loader2 className="h-5 w-5 animate-spin" /> : <Icons.MessageSquare className="h-5 w-5" />}
                {testWhatsAppLoading ? 'Dispatched...' : 'Trigger WABA Dispatch'}
              </button>
            </div>
          </div>
        ) : (
          <div className="relative flex flex-col md:flex-row items-center justify-between gap-8">
            <div className="space-y-2 max-w-xl">
               <div className="flex items-center gap-3">
                  <span className="bg-white/20 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider">WhatsApp diagnostic</span>
                  <span className="h-1.5 w-1.5 bg-orange-400 rounded-full animate-pulse"></span>
               </div>
               <h3 className="text-xl sm:text-2xl font-bold tracking-tight">WhatsApp Connection Tester</h3>
               <p className="text-orange-50 text-sm font-medium">Verify your OpenWA configuration instantly. We will send a test message to <strong>{settings.adminNotificationPhone || 'No number set'}</strong>.</p>
            </div>
            <button 
              type="button" 
              onClick={handleSendTestWhatsApp}
              disabled={testWhatsAppLoading || !settings.whatsappEnabled}
              className="bg-white text-[#075E54] px-10 py-5 rounded-2xl font-black text-sm tracking-widest uppercase shadow-xl hover:scale-105 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-3 shrink-0"
            >
              {testWhatsAppLoading ? <Icons.Loader2 className="h-5 w-5 animate-spin" /> : <Icons.MessageSquare className="h-5 w-5" />}
              {testWhatsAppLoading ? 'Sending...' : 'Send Test WhatsApp'}
            </button>
          </div>
        )}

        {testWhatsAppStatus && (
           <div className={`mt-8 p-6 rounded-2xl border-2 animate-in fade-in zoom-in duration-300 ${testWhatsAppStatus.success ? 'bg-white/10 border-white/20 text-white' : 'bg-red-500/20 border-red-500/30 text-white'}`}>
             <div className="flex items-start gap-4 text-left">
                {testWhatsAppStatus.success ? <Icons.CheckCircle2 className="h-8 w-8 text-white shrink-0" /> : <Icons.AlertCircle className="h-8 w-8 text-white shrink-0" />}
                <div className="space-y-1">
                   <p className="text-lg font-black tracking-tight">{testWhatsAppStatus.success ? 'WhatsApp Online!' : 'Send Failed'}</p>
                   <p className="text-sm font-medium opacity-90">{testWhatsAppStatus.message}</p>
                   {!testWhatsAppStatus.success && settings.whatsappProvider !== 'waba' && (
                      <div className="mt-4 bg-black/20 p-4 rounded-xl text-xs font-mono leading-relaxed border border-white/10 opacity-90 text-left">
                         <span className="font-black text-white underline mb-1 block">QUICK FIX:</span>
                         1. Ensure <strong>OpenWA Base URL</strong> and <strong>Session Name</strong> ({settings.openwaSessionId || 'baliadventours'}) are correct.<br/>
                         2. Verify your <strong>OpenWA API Key</strong>.<br/>
                         3. <strong>SESSION NOT RUNNING:</strong> Use the live controls below to start the WhatsApp session and generate your authentication QR code.
                      </div>
                   )}
                   {!testWhatsAppStatus.success && settings.whatsappProvider === 'waba' && (
                      <div className="mt-4 bg-black/20 p-4 rounded-xl text-xs font-mono leading-relaxed border border-white/10 opacity-90 text-left">
                         <span className="font-black text-white underline mb-1 block">QUICK FIX FOR WABA:</span>
                         1. Ensure <strong>WABA Access Token</strong> and <strong>Phone Number ID</strong> are correct in communication settings.<br/>
                         2. Double check if your recipient phone number is fully formatted with country code (e.g., 628123456789).<br/>
                         3. If sending in Template Mode, confirm the template name and language code exist and are approved in Meta WhatsApp Manager.<br/>
                         4. In Non-Template Mode, ensure the recipient has initiated contact within the last 24 hours.
                      </div>
                   )}
                </div>
             </div>
           </div>
        )}

        {/* Real-time Session Connector */}
        {settings.whatsappProvider !== 'waba' && (
          <div className="mt-8 pt-8 border-t border-white/20">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1 text-left">
                <h4 className="text-lg font-bold flex items-center gap-2">
                  <Icons.Settings className="h-5 w-5" />
                  Live Session Control
                </h4>
                <p className="text-xs text-orange-100">
                  Manage the active WhatsApp connection state on your gateway dynamically.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCheckWhatsAppStatus}
                  disabled={waSessionLoading}
                  className="bg-white/10 hover:bg-white/20 active:bg-white/30 border border-white/25 text-white px-5 py-2.5 rounded-xl font-bold text-xs tracking-wider uppercase transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {waSessionLoading ? <Icons.Loader2 className="h-4 w-4 animate-spin" /> : <Icons.RefreshCw className="h-4 w-4" />}
                  Check Connection Status
                </button>
                <button
                  type="button"
                  onClick={handleStartWhatsAppSession}
                  disabled={waSessionLoading}
                  className="bg-orange-500 hover:bg-primary border border-orange-400 text-white px-5 py-2.5 rounded-xl font-bold text-xs tracking-wider uppercase transition-all flex items-center gap-2 shadow-md disabled:opacity-50 cursor-pointer"
                >
                  <Icons.Play className="h-4 w-4 fill-current" />
                  Initialize/Start Session
                </button>
              </div>
            </div>

            {waActionMessage && (
              <div className="mt-4 text-xs font-mono bg-black/30 p-3 rounded-lg text-orange-300 text-left">
                {waActionMessage}
              </div>
            )}

            {waSessionStatus && (
              <div className="mt-6 bg-white/10 border border-white/15 p-5 rounded-2xl grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 animate-in fade-in slide-in-from-top-4 duration-300 text-left">
                <div className="space-y-1">
                  <span className="text-[10px] font-black uppercase text-emerald-250">Session ID</span>
                  <p className="font-mono text-sm font-bold">{waSessionStatus.name || settings.openwaSessionId || 'baliadventours'}</p>
                </div>

                <div className="space-y-1">
                  <span className="text-[10px] font-black uppercase text-emerald-250">Connection State</span>
                  <div className="flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${
                      waSessionStatus.status === 'ready' ? 'bg-orange-400 animate-pulse' :
                      waSessionStatus.status === 'qr_ready' ? 'bg-yellow-400 animate-pulse' :
                      waSessionStatus.status === 'initializing' || waSessionStatus.status === 'authenticating' ? 'bg-indigo-400 animate-pulse' : 'bg-red-450'
                    }`}></span>
                    <p className="font-bold uppercase tracking-wider text-sm">{waSessionStatus.status || 'UNKNOWN'}</p>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="text-[10px] font-black uppercase text-emerald-250">Linked Phone</span>
                  <p className="text-sm font-bold">{waSessionStatus.phone ? `+${waSessionStatus.phone}` : 'Not linked'}</p>
                </div>
              </div>
            )}

            {waQrCode && (
              <div className="mt-6 flex flex-col items-center bg-white text-gray-900 p-6 rounded-2xl max-w-sm mx-auto shadow-xl border border-white/20 animate-in zoom-in duration-300">
                <span className="text-xs font-black text-[#075E54] uppercase tracking-widest mb-3">Scan this QR Code via WhatsApp</span>
                <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                  <img src={waQrCode} alt="WhatsApp QR Code" className="w-[200px] h-[200px]" referrerPolicy="no-referrer" />
                </div>
                <p className="text-[10px] text-gray-500 text-center font-medium mt-3 leading-relaxed">
                  Open WhatsApp on your phone, navigate to Linked Devices, and scan the QR code to authenticate the <strong>{settings.openwaSessionId || 'baliadventours'}</strong> session.
                </p>
                <button
                  type="button"
                  onClick={handleCheckWhatsAppStatus}
                  className="mt-4 w-full bg-[#075E54] hover:bg-[#128C7E] text-white py-3 rounded-xl font-bold text-xs uppercase tracking-wider transition-all"
                >
                  I Scanned It! Verify Connection
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <form onSubmit={handleSave} className="space-y-12">
        {saveStatus && (
          <div className={`p-5 rounded-xl border-2 ${saveStatus.success ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'} flex items-start gap-4 font-bold text-sm animate-in fade-in duration-200`}>
            {saveStatus.success ? <Icons.CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" /> : <Icons.AlertCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />}
            <div className="space-y-1">
              <p className="font-black">{saveStatus.success ? 'Success!' : 'Error Saving Settings'}</p>
              <p className="font-medium text-xs opacity-90">{saveStatus.message}</p>
            </div>
          </div>
        )}
        <section className="bg-white p-8 rounded-[10px] border border-gray-100 shadow-sm space-y-8">
            <div className="flex items-center justify-between mb-2">
               <div className="flex items-center gap-4">
                 <div className="h-10 w-10 bg-indigo-50 rounded-lg flex items-center justify-center text-indigo-600">
                    <Icons.Sparkles className="h-5 w-5" />
                 </div>
                 <h3 className="text-xl font-bold text-gray-900">AI Intelligence (Google Gemini)</h3>
               </div>
            </div>

            <div className="grid md:grid-cols-2 gap-8">
               <div className="space-y-4">
                 <div className="space-y-2">
                   <div className="flex justify-between items-center">
                     <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Gemini API Key</label>
                     <span className="text-[10px] font-bold text-indigo-500 bg-indigo-50 px-2 py-0.5 rounded-full">Securely Stored</span>
                   </div>
                   <input 
                     type="password"
                     value={settings.geminiApiKey || ''}
                     onChange={e => setSettings({ ...settings, geminiApiKey: e.target.value })}
                     placeholder="Enter your Google AI Studio API Key"
                     className="w-full rounded-[10px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-indigo-500 focus:bg-white focus:outline-none transition-all font-mono"
                   />
                   <p className="text-[10px] text-gray-400 font-medium">This key powers the AI Tour Builder. You can get a free key from Google AI Studio.</p>
                 </div>
               </div>
               
               <div className="bg-indigo-50/30 p-6 rounded-xl border border-indigo-100">
                 <div className="flex gap-4">
                   <Icons.Lightbulb className="h-6 w-6 text-indigo-600 shrink-0" />
                   <div className="space-y-2">
                      <h4 className="font-bold text-gray-900 text-sm">How it works</h4>
                      <p className="text-xs text-gray-600 font-medium leading-relaxed">
                         The API key is used to communicate with Gemini 1.5 Flash. 
                         It's stored in your secure database and used whenever you click "AI Magic Builder".
                      </p>
                      <a 
                        href="https://aistudio.google.com/app/apikey" 
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="text-[10px] font-black text-indigo-600 uppercase tracking-widest flex items-center gap-1 mt-2 hover:underline"
                      >
                        Get Key Here <Icons.Globe className="h-3 w-3" />
                      </a>
                   </div>
                 </div>
               </div>
            </div>
         </section>
        <section className="bg-white p-8 rounded-[10px] border border-gray-100 shadow-sm space-y-8">
           <div className="flex items-center gap-4 mb-2">
              <div className="h-10 w-10 bg-orange-50 rounded-lg flex items-center justify-center text-primary">
                 <Icons.Mail className="h-5 w-5" />
              </div>
              <h3 className="text-xl font-bold text-gray-900">Email Provider</h3>
           </div>
           
           <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
              <div className="space-y-2">
                 <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Select Provider</label>
                 <select 
                   value={settings.emailProvider}
                   onChange={e => setSettings({ ...settings, emailProvider: e.target.value as any })}
                   className="w-full rounded-[10px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold appearance-none bg-white"
                 >
                   <option value="none">Disabled (No Emails)</option>
                   <option value="resend">Resend (Recommended)</option>
                   <option value="sendgrid">SendGrid</option>
                    <option value="brevo">Brevo (Sendinblue)</option>
                    <option value="gmail">Gmail SMTP (Direct Method)</option>
                     <option value="enginemailer">Enginemailer</option>
                     <option value="mailjet">Mailjet</option>
                 </select>
              </div>

              {settings.emailProvider === 'gmail' && (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Gmail Address</label>
                    <input 
                      type="email"
                      value={settings.gmailUser || ''}
                      onChange={e => setSettings({ ...settings, gmailUser: e.target.value })}
                      placeholder="baliadventours@gmail.com"
                      className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
                    />
                  </div>
                  <div className="space-y-2 lg:col-span-1">
                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Google App Password</label>
                    <input 
                      type="password"
                      value={settings.gmailAppPassword || ''}
                      onChange={e => setSettings({ ...settings, gmailAppPassword: e.target.value })}
                      placeholder="xxxx xxxx xxxx xxxx"
                      className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                    />
                  </div>
                  <div className="md:col-span-2 lg:col-span-3 bg-secondary/5 p-6 rounded-xl border border-secondary/20">
                    <div className="flex gap-4">
                      <Icons.Info className="h-6 w-6 text-secondary shrink-0" />
                      <div className="space-y-2">
                         <h4 className="font-bold text-gray-900 text-sm underline">How to get a Google App Password?</h4>
                         <ul className="text-xs text-gray-600 space-y-1 list-disc pl-4 font-medium leading-relaxed">
                            <li>Turn on <strong>2-Step Verification</strong> in your Google Account settings.</li>
                            <li>Search for "App Passwords" in your account search bar.</li>
                            <li>Select "Mail" and "Other (Custom name)" and type "Bali Website".</li>
                            <li>Copy the 16-character code and paste it here.</li>
                         </ul>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {settings.emailProvider !== 'none' && settings.emailProvider !== 'gmail' && settings.emailProvider !== 'mailjet' && (
                <div className="space-y-2 lg:col-span-2">
                   <div className="flex justify-between items-center">
                     <label className="text-xs font-black text-gray-400 uppercase tracking-widest">API Key</label>
                     <span className="text-[10px] font-bold text-orange-500 bg-orange-50 px-2 py-0.5 rounded-full">Env Vars Supported</span>
                   </div>
                   <input 
                     type="password"
                     value={settings.emailApiKey || ''}
                     onChange={e => setSettings({ ...settings, emailApiKey: e.target.value })}
                     placeholder={
                       settings.emailProvider === "enginemailer"
                         ? "Enter your Enginemailer API key or use ENGINEMAILER_API_KEY env var"
                         : `Enter your ${settings.emailProvider} API key or use BREVO_API_KEY env var`
                     }
                     className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                   />
                   <p className="text-[10px] text-gray-400 font-medium">Use the "Settings" menu to add your API key securely as an environment variable.</p>
                </div>
              )}

              {settings.emailProvider === 'mailjet' && (
                <>
                  <div className="space-y-2">
                     <div className="flex justify-between items-center">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest font-mono">Mailjet API Key (Public)</label>
                       <span className="text-[10px] font-bold text-orange-500 bg-orange-50 px-2 py-0.5 rounded-full">Or use Env Vars</span>
                     </div>
                     <input 
                       type="text"
                       value={settings.emailApiKey?.includes(':') ? settings.emailApiKey.split(':')[0] : (settings.emailApiKey || '')}
                       onChange={e => {
                         const currentSecret = settings.emailApiKey?.includes(':') ? settings.emailApiKey.split(':')[1] : '';
                         setSettings({ ...settings, emailApiKey: `${e.target.value.trim()}:${currentSecret}` });
                       }}
                       placeholder="Enter Mailjet Public API Key"
                       className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                     />
                  </div>
                  <div className="space-y-2">
                     <label className="text-xs font-black text-gray-400 uppercase tracking-widest font-mono">Mailjet API Secret (Private)</label>
                     <input 
                       type="password"
                       value={settings.emailApiKey?.includes(':') ? settings.emailApiKey.split(':')[1] : ''}
                       onChange={e => {
                         const currentKey = settings.emailApiKey?.includes(':') ? settings.emailApiKey.split(':')[0] : (settings.emailApiKey || '');
                         setSettings({ ...settings, emailApiKey: `${currentKey}:${e.target.value.trim()}` });
                       }}
                       placeholder="Enter Mailjet Private Secret Key"
                       className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                     />
                  </div>
                </>
              )}

              <div className="space-y-2">
                 <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Sender Email</label>
                 <input 
                   required
                   type="email"
                   value={settings.senderEmail}
                   onChange={e => setSettings({ ...settings, senderEmail: e.target.value })}
                   className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
                 />
              </div>

              <div className="space-y-2">
                 <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Sender Name</label>
                 <input 
                   required
                   value={settings.senderName}
                   onChange={e => setSettings({ ...settings, senderName: e.target.value })}
                   className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
                 />
              </div>

              <div className="space-y-2">
                 <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Admin Notification Email</label>
                 <input 
                   required
                   type="email"
                   value={settings.adminNotificationEmail}
                   onChange={e => setSettings({ ...settings, adminNotificationEmail: e.target.value })}
                   className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
                 />
              </div>
           </div>
        </section>

        <section className="bg-white p-8 rounded-[10px] border border-gray-100 shadow-sm space-y-8">
           <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-4">
                <div className="h-10 w-10 bg-orange-50 rounded-lg flex items-center justify-center text-[#075E54]">
                   <Icons.Phone className="h-5 w-5" />
                </div>
                <h3 className="text-xl font-bold text-gray-900">WhatsApp Automation</h3>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={settings.whatsappEnabled} 
                    onChange={e => setSettings({ ...settings, whatsappEnabled: e.target.checked })}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-gray-200 peer-checked:bg-primary rounded-full relative transition-all after:content-[''] after:absolute after:h-5 after:w-5 after:bg-white after:rounded-full after:top-0.5 after:left-0.5 peer-checked:after:left-5.5 after:transition-all"></div>
                  <span className="text-xs font-black text-gray-500 uppercase tracking-widest">Master Switch</span>
                </label>
              </div>
           </div>

           <div className="grid md:grid-cols-2 gap-8">
               <div className="space-y-4">
                 <div className="space-y-2">
                   <label className="text-xs font-black text-gray-400 uppercase tracking-widest">WhatsApp Gateway Provider</label>
                   <select 
                     value={settings.whatsappProvider || 'openwa'}
                     onChange={e => setSettings({ ...settings, whatsappProvider: e.target.value as 'openwa' | 'waba' })}
                     className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold cursor-pointer"
                   >
                     <option value="openwa">OpenWA (Self-hosted / REST Gateway)</option>
                     <option value="waba">WABA (WhatsApp Business Platform / Cloud API)</option>
                   </select>
                   <p className="text-[10px] text-gray-400 font-medium">Choose between your own self-hosted OpenWA instance or official Meta Cloud API.</p>
                 </div>

                 <div className="space-y-2">
                   <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Admin Notification Phone</label>
                   <input 
                     type="text"
                     value={settings.adminNotificationPhone || ''}
                     onChange={e => setSettings({ ...settings, adminNotificationPhone: e.target.value })}
                     placeholder="+628xxx"
                     className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-bold"
                   />
                   <p className="text-[10px] text-gray-400 font-medium">Phone number that will receive new booking alerts.</p>
                 </div>

                 {(settings.whatsappProvider === 'waba') ? (
                   <>
                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">WABA Access Token</label>
                       <input 
                         type="password"
                         value={settings.wabaAccessToken || ''}
                         onChange={e => setSettings({ ...settings, wabaAccessToken: e.target.value })}
                         placeholder="Meta System User token"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                       <p className="text-[10px] text-gray-400 font-medium">System User token with whatsapp_business_messaging permissions.</p>
                     </div>

                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">WABA Phone Number ID</label>
                       <input 
                         type="text"
                         value={settings.wabaPhoneNumberId || ''}
                         onChange={e => setSettings({ ...settings, wabaPhoneNumberId: e.target.value })}
                         placeholder="e.g. 104847294829"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                       <p className="text-[10px] text-gray-400 font-medium">The Phone Number ID displayed in your Facebook App Developer console.</p>
                     </div>

                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Default Template Name (Optional)</label>
                       <input 
                         type="text"
                         value={settings.wabaTemplateName || ''}
                         onChange={e => setSettings({ ...settings, wabaTemplateName: e.target.value })}
                         placeholder="e.g. booking_confirmation"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                       <p className="text-[10px] text-gray-400 font-medium">If empty, standard text messages are used. If specified, WABA template message is triggered.</p>
                     </div>

                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Template Language Code</label>
                       <input 
                         type="text"
                         value={settings.wabaLanguageCode || 'id'}
                         onChange={e => setSettings({ ...settings, wabaLanguageCode: e.target.value })}
                         placeholder="e.g. id, en"
                          className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                        />
                      </div>

                      <div className="space-y-2">
                        <label className="text-xs font-black text-gray-400 uppercase tracking-widest">WABA Webhook Verify Token</label>
                        <input 
                          type="text"
                          value={settings.wabaVerifyToken || 'baliadventours'}
                          onChange={e => setSettings({ ...settings, wabaVerifyToken: e.target.value })}
                          placeholder="e.g. baliadventours"
                          className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                        />
                        <p className="text-[10px] text-gray-400 font-medium">Configure this string as the Verification Token in your Meta Developer App Webhook settings.</p>
                      </div>

                      <div className="space-y-2">
                        <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Template Language Code</label>
                        <input 
                          type="text"
                          value={settings.wabaLanguageCode || 'id'}
                          onChange={e => setSettings({ ...settings, wabaLanguageCode: e.target.value })}
                          placeholder="e.g. id, en"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                     </div>
                   </>
                 ) : (
                   <>
                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">OpenWA API Key</label>
                       <input 
                         type="password"
                         value={settings.openwaApiKey || ''}
                         onChange={e => setSettings({ ...settings, openwaApiKey: e.target.value })}
                         placeholder="Enter your OpenWA API key"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                       <p className="text-[10px] text-gray-400 font-medium">Get this from your OpenWA Dashboard.</p>
                     </div>

                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">OpenWA Session Name</label>
                       <input 
                         type="text"
                         value={settings.openwaSessionId || ''}
                         onChange={e => setSettings({ ...settings, openwaSessionId: e.target.value })}
                         placeholder="e.g. baliadventours"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                       <p className="text-[10px] text-gray-400 font-medium">Required for multi-session dashboards. Tip: If the name doesn't work, try using just the number (e.g. 62812...).</p>
                     </div>

                     <div className="space-y-2">
                       <label className="text-xs font-black text-gray-400 uppercase tracking-widest">OpenWA Base URL</label>
                       <input 
                         type="text"
                         value={settings.openwaBaseUrl || ''}
                         onChange={e => setSettings({ ...settings, openwaBaseUrl: e.target.value })}
                         placeholder="https://your-openwa-instance.railway.app"
                         className="w-full rounded-[12px] border-2 border-gray-50 bg-gray-50/50 p-4 focus:border-primary focus:bg-white focus:outline-none transition-all font-mono"
                       />
                       <p className="text-[10px] text-gray-400 font-medium">The URL of your OpenWA instance.</p>
                     </div>
                   </>
                 )}
               </div>
               
               {settings.whatsappProvider === 'waba' ? (
                 <div className="bg-[#E7F3FF] p-6 rounded-xl border border-blue-100 flex flex-col justify-between">
                   <div className="flex gap-4">
                     <Icons.ShieldCheck className="h-6 w-6 text-blue-600 shrink-0" />
                     <div className="space-y-2">
                        <h4 className="font-bold text-gray-900 text-sm">WABA Cloud API Active</h4>
                        <p className="text-xs text-gray-600 font-medium leading-relaxed">
                           System uses <strong>WhatsApp Business Platform (Cloud API)</strong> from Meta to deliver transaction notifications.
                        </p>
                        <div className="mt-4 p-4 bg-white/50 rounded-lg border border-blue-100/20">
                           <p className="text-[10px] font-black text-blue-700 uppercase tracking-widest mb-1">Configuration Guide</p>
                           <ul className="text-[9px] text-gray-500 list-disc pl-4 space-y-1">
                             <li>Create a Meta Developer app and set up <strong>WhatsApp</strong> product.</li>
                             <li className="bg-blue-50/50 p-2.5 rounded-lg border border-blue-100/50 my-2 space-y-1">
                               <p className="font-bold text-blue-800 text-[10px] uppercase">Webhook Configuration (Copy these to Meta App):</p>
                               <div className="space-y-1 text-left">
                                 <div>
                                   <span className="font-semibold text-gray-700 block">Callback URL:</span>
                                   <div className="flex items-center gap-1.5 mt-0.5">
                                     <code className="bg-white px-2 py-1 rounded border text-[10px] font-mono select-all flex-1 break-all text-blue-900 font-bold">
                                       {typeof window !== 'undefined' ? `${window.location.origin}/api/whatsapp/webhook` : '/api/whatsapp/webhook'}
                                     </code>
                                     <button
                                       type="button"
                                       onClick={() => {
                                         const url = typeof window !== 'undefined' ? `${window.location.origin}/api/whatsapp/webhook` : '/api/whatsapp/webhook';
                                         navigator.clipboard.writeText(url);
                                         alert('Callback URL copied to clipboard!');
                                       }}
                                       className="bg-primary hover:bg-primary-hover text-white px-2.5 py-1 rounded text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer"
                                     >
                                       Copy
                                     </button>
                                   </div>
                                 </div>
                                 <div className="pt-1">
                                   <span className="font-semibold text-gray-700 block">Verify Token:</span>
                                   <div className="flex items-center gap-1.5 mt-0.5">
                                     <code className="bg-white px-2 py-1 rounded border text-[10px] font-mono select-all flex-1 text-slate-900 font-bold">
                                       {settings.wabaVerifyToken || 'baliadventours'}
                                     </code>
                                     <button
                                       type="button"
                                       onClick={() => {
                                         navigator.clipboard.writeText(settings.wabaVerifyToken || 'baliadventours');
                                         alert('Verify Token copied to clipboard!');
                                       }}
                                       className="bg-primary hover:bg-primary-hover text-white px-2.5 py-1 rounded text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer"
                                     >
                                       Copy
                                     </button>
                                   </div>
                                 </div>
                               </div>
                             </li>
                             <li>Obtain a Permanent <strong>System User Access Token</strong> with <code>whatsapp_business_messaging</code> permission.</li>
                             <li>Configure your WABA <strong>Phone Number ID</strong> (found in Meta Developer Portal).</li>
                             <li>
                               <strong>Pro Tip:</strong> Create a template on Meta Manager with a single body parameter <code>{"{{1}}"}</code>. The system will automatically inject the full booking details into it for 100% dynamic notifications!
                             </li>
                           </ul>
                        </div>
                     </div>
                   </div>
                 </div>
               ) : (
                 <div className="bg-orange-50 p-6 rounded-xl border border-orange-100 flex flex-col justify-between">
                   <div className="flex gap-4">
                     <Icons.ShieldCheck className="h-6 w-6 text-primary shrink-0" />
                     <div className="space-y-2">
                        <h4 className="font-bold text-gray-900 text-sm">OpenWA API Connected</h4>
                        <p className="text-xs text-gray-600 font-medium leading-relaxed">
                           System uses your custom <strong>OpenWA</strong> server to send notifications. Ideal for advanced self-hosted instance configurations.
                        </p>
                        <div className="mt-4 p-4 bg-white/50 rounded-lg border border-orange-100/20">
                           <p className="text-[10px] font-black text-primary uppercase tracking-widest mb-1">Configuration Needed</p>
                           <ul className="text-[9px] text-gray-500 list-disc pl-4 space-y-1">
                             <li>Get your <strong>API Key</strong> from your <a href="https://openwa-dashboard-production-b24e.up.railway.app/message-tester" target="_blank" className="underline font-bold">OpenWA Dashboard</a>.</li>
                             <li>Configure the Session ID and verify your server is scanning and active.</li>
                             <li>Ensure the <strong>Base URL</strong> matches your hosted OpenWA instance.</li>
                           </ul>
                        </div>
                     </div>
                   </div>
                 </div>
               )}
            </div>

           <div className="space-y-6 pt-4">
              <h4 className="text-sm font-black text-gray-900 uppercase tracking-widest">Automation Templates</h4>
              
              <div className="grid grid-cols-1 gap-4">
                {settings.whatsappTemplates && Object.keys(settings.whatsappTemplates).map((key) => {
                   const template = settings.whatsappTemplates[key as keyof typeof settings.whatsappTemplates];
                   return (
                     <div key={key} className="bg-gray-50/50 rounded-xl p-6 border border-gray-100 space-y-4">
                        <div className="flex items-center justify-between">
                           <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">{key.replace(/_/g, ' ')}</span>
                           <label className="flex items-center gap-2 cursor-pointer">
                              <input 
                                type="checkbox" 
                                checked={template?.enabled}
                                onChange={e => {
                                   const next = { ...settings };
                                   next.whatsappTemplates[key as keyof typeof settings.whatsappTemplates].enabled = e.target.checked;
                                   setSettings(next);
                                }}
                                className="sr-only peer"
                              />
                              <div className="w-8 h-4 bg-gray-200 peer-checked:bg-[#0668E1] rounded-full relative transition-all after:content-[''] after:absolute after:h-3 after:w-3 after:bg-white after:rounded-full after:top-0.5 after:left-0.5 peer-checked:after:left-4 after:transition-all"></div>
                           </label>
                        </div>
                        <textarea 
                           rows={3}
                           value={template?.message}
                           onChange={e => {
                              const next = { ...settings };
                              next.whatsappTemplates[key as keyof typeof settings.whatsappTemplates].message = e.target.value;
                              setSettings(next);
                           }}
                           className="w-full bg-white rounded-xl border-2 border-gray-100 p-4 text-sm font-medium focus:border-[#0668E1] transition-all focus:outline-none" 
                        />
                     </div>
                   )
                })}
              </div>
           </div>
        </section>

        <section className="bg-white p-10 rounded-[10px] border border-gray-100 shadow-sm overflow-hidden relative">
           <div className="absolute top-0 right-0 p-8 opacity-[0.03]">
              <Icons.FileCode className="h-40 w-40" />
           </div>
           
           <div className="relative space-y-8">
              <div className="flex items-center gap-5">
                <div className="h-16 w-16 bg-blue-50 rounded-2xl flex items-center justify-center text-blue-600 shadow-inner">
                   <Icons.FileCode className="h-8 w-8" />
                </div>
                <div>
                   <h3 className="text-2xl font-black text-gray-900 tracking-tight">Email Content Engine</h3>
                   <p className="text-sm font-medium text-gray-500">Email templates are now strictly managed via source code for maximum reliability.</p>
                </div>
              </div>

              <div className="grid md:grid-cols-2 gap-10">
                 <div className="space-y-6">
                    <div className="p-6 bg-gray-50 rounded-2xl border border-gray-100 space-y-4">
                       <h4 className="text-sm font-black text-gray-900 uppercase tracking-widest flex items-center gap-2">
                          <Icons.Search className="h-4 w-4 text-primary" />
                          Where to edit content?
                       </h4>
                       <p className="text-xs text-gray-600 leading-relaxed font-semibold">
                          To update the subject line or body of any automated email, you must modify the following file in your project directory:
                       </p>
                       <code className="block p-4 bg-gray-900 text-orange-400 font-mono text-xs rounded-xl border border-gray-700 shadow-lg">
                          /src/services/emailTemplates.ts
                       </code>
                       <div className="flex items-center gap-2 text-[10px] text-red-700 font-bold uppercase bg-red-50 p-3 rounded-lg border border-red-200">
                          <Icons.AlertCircle className="h-4 w-4 text-red-600" />
                          Database Overrides are now Disabled
                       </div>
                    </div>
                    
                    <div className="p-6 bg-orange-50 rounded-2xl border border-orange-100 space-y-3">
                       <h4 className="text-sm font-black text-orange-900 uppercase tracking-widest">Available Merge Tags</h4>
                       <div className="grid grid-cols-2 gap-2">
                          {MERGE_TAGS.slice(0, 8).map(tag => (
                             <div key={tag.tag} className="bg-white/60 p-2 rounded-lg text-[10px] font-bold text-gray-700 border border-orange-200">
                                {tag.tag}
                             </div>
                          ))}
                          <div className="bg-primary text-white p-2 rounded-lg text-[10px] font-black text-center uppercase">
                             + Many More
                          </div>
                       </div>
                    </div>
                 </div>

                 <div className="space-y-6">
                    <div className="bg-brand-soft border border-brand-border rounded-xl p-6 text-slate-900 relative overflow-hidden">
                       <div className="relative space-y-4">
                          <div className="flex items-center gap-3">
                             <div className="h-9 w-9 bg-primary rounded-lg flex items-center justify-center">
                                <Icons.Terminal className="h-4 w-4 text-white" />
                             </div>
                             <p className="text-xs font-bold uppercase tracking-wider text-primary-hover">Developer Mode Active</p>
                          </div>
                          <p className="text-sm text-slate-700 font-medium leading-relaxed">
                            "By moving templates to the code, your emails are version-controlled and faster to load without database sync drift."
                          </p>
                          <div className="pt-2 flex items-center gap-2.5">
                             <div className="h-0.5 w-8 bg-primary rounded-full"></div>
                             <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500">Caspla Bali Group System</span>
                          </div>
                       </div>
                    </div>
                 </div>
              </div>
           </div>
        </section>

        <div className="flex justify-end pt-8 border-t border-gray-100">
           <button 
             type="submit" 
             disabled={isSaving}
             className="bg-primary text-white px-12 py-4 rounded-xl font-black text-sm tracking-widest uppercase shadow-xl hover:bg-orange-700 transition-all flex items-center gap-2"
           >
             {isSaving ? <Icons.Loader2 className="animate-spin h-5 w-5" /> : <Icons.Save className="h-5 w-5" />}
             Save Communication Settings
           </button>
        </div>
      </form>

      {/* NEW: Real-time Email Trace & Diagnostic Console */}
      <div className="bg-white p-8 rounded-[10px] border border-gray-100 shadow-sm space-y-6 mt-12">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-gray-100">
          <div className="flex items-center gap-4">
            <div className="h-10 w-10 bg-gray-50 rounded-lg flex items-center justify-center text-gray-700">
              <Icons.Terminal className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-xl font-bold text-gray-900">Email Trace & Log Analyzer</h3>
              <p className="text-xs text-gray-500 font-medium">Investigate real-time email triggers, supplier alerts, and trace failure points instantly.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={fetchDiagnosticLogs}
            disabled={logsLoading}
            className="bg-gray-50 hover:bg-gray-100 active:bg-gray-200 text-gray-700 px-5 py-2.5 rounded-xl font-bold text-xs tracking-wider uppercase transition-all flex items-center gap-2 border border-gray-100 disabled:opacity-55"
          >
            {logsLoading ? <Icons.Loader2 className="h-4 w-4 animate-spin text-gray-500" /> : <Icons.RefreshCw className="h-4 w-4" />}
            Refresh Trace Logs
          </button>
        </div>

        {logsLoading && diagnosticLogs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-gray-400 gap-3">
            <Icons.Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-xs font-bold uppercase tracking-wider">Fetching live channel records...</p>
          </div>
        ) : diagnosticLogs.length === 0 ? (
          <div className="bg-gray-50 rounded-xl p-8 text-center text-gray-500 border border-dashed border-gray-200">
            <Icons.MailCheck className="h-10 w-10 mx-auto text-gray-300 mb-3" />
            <p className="text-sm font-bold">No dispatch histories logged yet.</p>
            <p className="text-xs text-gray-450 mt-1">Try triggering a "Send Test mail" above to populate the local tracker.</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-hidden border border-gray-100 rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-gray-50 text-gray-400 uppercase tracking-widest text-[9px] font-black border-b border-gray-100">
                    <th className="p-4">Timestamp</th>
                    <th className="p-4">Trigger / Email Type</th>
                    <th className="p-4">Recipient (To)</th>
                    <th className="p-4">Mailer Provider</th>
                    <th className="p-4">Delivery Status</th>
                    <th className="p-4 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {diagnosticLogs.map((log) => {
                    const isExpanded = expandedLogId === log.id;
                    const dateDisplay = log.createdAt?.seconds 
                      ? new Date(log.createdAt.seconds * 1000).toLocaleString() 
                      : (log.createdAt ? new Date(log.createdAt).toLocaleString() : 'Just now');

                    return (
                      <>
                        <tr 
                          key={log.id} 
                          onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                          className="hover:bg-gray-50/50 cursor-pointer transition-colors duration-150"
                        >
                          <td className="p-4 font-mono text-gray-500">{dateDisplay}</td>
                          <td className="p-4 font-bold text-gray-900">
                            <span className="font-mono bg-gray-105 px-2 py-0.5 rounded text-gray-700 font-medium">
                              {log.type}
                            </span>
                          </td>
                          <td className="p-4 text-gray-600 font-medium break-all max-w-[200px]">{log.to}</td>
                          <td className="p-4 font-mono text-gray-500 uppercase">{log.provider || 'N/A'}</td>
                          <td className="p-4">
                            {log.status === 'success' && (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-orange-50 text-orange-700 border border-orange-100">
                                <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse"></span>
                                Delivered
                              </span>
                            )}
                            {log.status === 'skipped' && (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-red-50 text-red-700 border border-red-200">
                                <span className="h-1.5 w-1.5 rounded-full bg-red-500"></span>
                                Skipped
                              </span>
                            )}
                            {log.status === 'failed' && (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-rose-50 text-rose-750 border border-rose-100">
                                <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse"></span>
                                Def refused
                              </span>
                            )}
                          </td>
                          <td className="p-4 text-right">
                            <button
                              type="button"
                              className="text-primary hover:text-emerald-750 font-black uppercase tracking-wider text-[10px] hover:underline"
                            >
                              {isExpanded ? 'Collapse' : 'Analyze'}
                            </button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-gray-50/70">
                            <td colSpan={6} className="p-6 border-b border-gray-100">
                              <div className="bg-gray-950 text-gray-200 p-6 rounded-2xl font-mono text-xs space-y-4 shadow-inner max-w-full overflow-x-auto relative leading-relaxed">
                                <span className="absolute top-4 right-4 text-[10px] font-bold text-gray-550 border border-gray-800 px-2 py-0.5 rounded">
                                  ID: {log.id}
                                </span>
                                <div>
                                  <p className="text-gray-500 text-[10px] uppercase font-black tracking-widest">SUBJECT LINE</p>
                                  <p className="text-white font-bold">{log.subject || 'N/A'}</p>
                                </div>
                                {log.bookingId && (
                                  <div>
                                    <p className="text-gray-500 text-[10px] uppercase font-black tracking-widest">BOOKING REFERENCE</p>
                                    <p className="text-orange-400 font-bold">#{log.bookingId.toUpperCase()}</p>
                                  </div>
                                )}
                                {log.reason && (
                                  <div>
                                    <p className="text-gray-550 text-[10px] uppercase font-black tracking-widest">DECISION REASON</p>
                                    <p className={`${log.status === 'failed' ? 'text-rose-400' : 'text-red-400'} font-bold`}>
                                      {log.reason}
                                    </p>
                                  </div>
                                )}
                                {log.errorDetails && (
                                  <div>
                                    <p className="text-rose-405 text-[10px] uppercase font-black tracking-widest mb-1.5">STACK TRACE / DETAILS</p>
                                    <pre className="bg-black/40 p-4 border border-rose-950/20 rounded-xl text-rose-300 font-mono text-[11px] leading-relaxed whitespace-pre-wrap max-h-56 overflow-y-auto">
                                      {log.errorDetails}
                                    </pre>
                                  </div>
                                )}
                                <div className="pt-2 flex items-center gap-1.5 text-gray-500 text-[10px]">
                                  <Icons.Info className="h-3.5 w-3.5 text-gray-500" />
                                  Email processed at container server node and logged atomically to Firebase.
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[10px] text-gray-400 font-medium">
              Showing the latest 25 delivery trace attempts. Expand any trace log to review complete payload details and connection stack traces.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

const PartnerListing = ({ 
  type, 
  users, 
  onSelect,
  onDelete,
  onViewTours,
  allTours = [],
  resetForm,
  setFormData,
  formData,
  setActiveMenu
}: { 
  type: 'supplier' | 'agent', 
  users: UserProfile[], 
  onSelect: (user: UserProfile) => void,
  onDelete: (user: UserProfile) => void,
  onViewTours?: (user: UserProfile) => void,
  allTours?: Tour[],
  resetForm: () => void,
  setFormData: (f: any) => void,
  formData: any,
  setActiveMenu: (m: any) => void
}) => {
  const filteredUsers = users.filter(u => u.role === type);

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
          {type === 'supplier' ? 'Official Suppliers' : 'Travel Agents'}
        </h2>
        <p className="text-gray-500 font-medium">
          {type === 'supplier' ? 'Manage your product providers and their tour inventory.' : 'Manage affiliated agents and their booking performance.'}
        </p>
      </div>

      <div className="bg-white rounded-[10px] border border-gray-100 shadow-sm overflow-hidden">
        <table className="w-full text-left">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-100">
              <th className="px-6 py-4 text-xs font-black text-gray-400 uppercase tracking-widest">Name / Company</th>
              <th className="px-6 py-4 text-xs font-black text-gray-400 uppercase tracking-widest">Contact Info</th>
              {type === 'supplier' && (
                <th className="px-6 py-4 text-xs font-black text-gray-400 uppercase tracking-widest">Tours</th>
              )}
              <th className="px-6 py-4 text-xs font-black text-gray-400 uppercase tracking-widest">
                {type === 'supplier' ? 'Commission Rate' : 'Agent Discount'}
              </th>
              <th className="px-6 py-4 text-xs font-black text-gray-400 uppercase tracking-widest text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {filteredUsers.map(u => (
              <tr key={u.uid} className="hover:bg-gray-50/50 transition-colors">
                <td className="px-6 py-4">
                  <div className="flex items-center gap-3">
                    <img src={u.photoURL} className="h-10 w-10 rounded-full border border-gray-100" referrerPolicy="no-referrer" />
                    <div>
                      <p className="text-sm font-black text-gray-900">{u.displayName}</p>
                      <p className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">{u.companyName || 'Individual'}</p>
                    </div>
                  </div>
                </td>
                <td className="px-6 py-4">
                  <p className="text-xs font-bold text-gray-600">{u.email}</p>
                  <p className="text-[10px] text-gray-400 font-medium">{u.phoneNumber || 'No Phone'}</p>
                </td>
                {type === 'supplier' && (
                  <td className="px-6 py-4">
                    <div className="flex flex-wrap gap-1 max-w-xs">
                      {allTours.filter(t => t.supplierId === u.uid).map(t => (
                        <button
                          key={t.id}
                          onClick={() => window.open(`/tours/${t.slug}`, '_blank')}
                          className="bg-gray-100 text-[9px] font-black uppercase text-gray-500 px-2 py-1 rounded-md hover:bg-primary/10 hover:text-primary transition-all whitespace-nowrap"
                          title={t.title}
                        >
                          {t.title}
                        </button>
                      ))}
                      {allTours.filter(t => t.supplierId === u.uid).length === 0 && (
                        <div className="flex flex-col items-center justify-center p-2 bg-gray-50 rounded-lg border border-dashed border-gray-200">
                          <span className="text-[10px] font-black text-gray-400 uppercase tracking-tight">No Tours Assigned</span>
                          <button 
                            onClick={() => {
                              resetForm();
                              setFormData({ ...formData, supplierId: u.uid, supplierName: u.companyName || u.displayName });
                              setActiveMenu('tours');
                            }}
                            className="text-[9px] font-bold text-primary hover:underline mt-1"
                          >
                            + Create First Tour
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                )}
                <td className="px-6 py-4">
                  <span className="text-sm font-black text-primary">
                    {type === 'supplier' ? `${u.commissionRate || 10}%` : `${u.discountRate || 0}%`}
                  </span>
                </td>
                <td className="px-6 py-4 text-right">
                  <div className="flex justify-end gap-2">
                    <button 
                      onClick={() => onSelect(u)}
                      className="bg-primary/10 text-primary hover:bg-primary hover:text-white px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all"
                    >
                      View Details
                    </button>
                    {type === 'supplier' && onViewTours && (
                      <button 
                        onClick={() => onViewTours(u)}
                        className="bg-orange-50 text-primary hover:bg-primary hover:text-white px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all"
                      >
                        Tours
                      </button>
                    )}
                    <button 
                      onClick={() => onDelete(u)}
                      className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
                      title="Delete Partner"
                    >
                      <Icons.Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {filteredUsers.length === 0 && (
              <tr>
                <td colSpan={4} className="px-6 py-12 text-center text-gray-400 font-bold uppercase text-xs tracking-widest">
                  No {type}s found in the system.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default function Admin() {
  const navigate = useNavigate();
  const [currentUserProfile, setCurrentUserProfile] = useState<UserProfile | null>(null);
  const [isAuthorized, setIsAuthorized] = useState<boolean | null>(null);

  // Client-side image WebP conversion tracker UI notifications
  const [optToast, setOptToast] = useState<{
    originalName: string;
    originalSizeKb: number;
    optimizedSizeKb: number;
    percentSaved: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    const handleOptimized = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail) {
        setOptToast(customEvent.detail);
        // Auto-dismiss after 7 seconds
        setTimeout(() => {
          setOptToast(prev => {
            if (prev?.originalName === customEvent.detail.originalName) {
              return null;
            }
            return prev;
          });
        }, 7000);
      }
    };

    window.addEventListener('image-optimized', handleOptimized);
    return () => {
      window.removeEventListener('image-optimized', handleOptimized);
    };
  }, []);
  const handleLogout = async () => {
    try {
      await signOut(auth);
      navigate('/login');
    } catch (error) {
      console.error('Error signing out:', error);
      alert('Failed to log out. Please try again.');
    }
  };

  const handleDeleteUser = async (user: UserProfile) => {
    const targetNorm = normalizeRole(user.role, user.email);
    if (targetNorm === 'boss') {
      alert("For security reasons, Boss (Superadmin) accounts cannot be deleted directly from the dashboard.");
      return;
    }

    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
      setPendingDeleteTarget({
        targetCollection: 'users',
        targetId: user.uid,
        targetLabel: `User: ${user.displayName || user.email}`,
      });
      return;
    }

    const confirmation = window.confirm(
      `Are you sure you want to delete ${user.displayName || user.email}?\n\n` +
      `This will permanently remove their profile, settings, and partner associations. This action cannot be undone.`
    );

    if (!confirmation) return;

    try {
      await deleteDoc(doc(db, 'users', user.uid));
      logSystemEvent({
        category: 'user',
        action: 'User Profile Deleted',
        entityType: 'users',
        entityId: user.uid,
        summary: `Deleted user ${user.displayName || user.email} (${user.role})`,
        actorProfile: currentUserProfile,
        severity: 'warning',
      });
      alert("User profile deleted successfully.");
    } catch (error) {
      console.error("Error deleting user", error);
      alert("Failed to delete user profile. They may have active associations.");
    }
  };

  const [tours, setTours] = useState<Tour[]>([]);
  const [inquiries, setInquiries] = useState<Inquiry[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [tourTypes, setTourTypes] = useState<TourType[]>([]);
  const [locations, setLocations] = useState<LocationMeta[]>([]);
  const [labels, setLabels] = useState<TourLabel[]>([]);
  const [globalAddOns, setGlobalAddOns] = useState<AddOn[]>([]);
  const [globalTransports, setGlobalTransports] = useState<TransportOption[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);

  // Reusable Platform-wide Media Gallery Picker state
  const [isGalleryOpen, setIsGalleryOpen] = useState(false);
  const [galleryUrls, setGalleryUrls] = useState<string[]>([]);
  const [loadingGallery, setLoadingGallery] = useState(false);
  const [gallerySelected, setGallerySelected] = useState<string[]>([]);
  const [isMultiSelect, setIsMultiSelect] = useState(false);
  const [galleryCallback, setGalleryCallback] = useState<((urls: string[]) => void) | null>(null);
  const [gallerySearch, setGallerySearch] = useState('');
  const [galleryFilterTab, setGalleryFilterTab] = useState('all');

  const openMediaGallery = async (callback: (urls: string[]) => void, multiSelect = false) => {
    setGalleryCallback(() => callback);
    setIsMultiSelect(multiSelect);
    setGallerySelected([]);
    setGallerySearch('');
    setGalleryFilterTab('all');
    setIsGalleryOpen(true);
    setLoadingGallery(true);
    
    try {
      const urlsSet = new Set<string>();
      
      // 1. Scan in-memory Tours
      tours.forEach(t => {
        if (t.featuredImage) urlsSet.add(t.featuredImage);
        if (t.gallery) t.gallery.forEach(url => { if (url) urlsSet.add(url); });
        if (t.itinerary) {
          t.itinerary.forEach(day => {
            if (day.image) urlsSet.add(day.image);
            if (typeof day.pickup === 'object' && day.pickup?.image) {
              urlsSet.add(day.pickup.image);
            }
          });
        }
        if (t.seo?.ogImage) urlsSet.add(t.seo.ogImage);
      });

      // 2. Scan Tour Editor form state (current edit session)
      if (formData?.featuredImage) urlsSet.add(formData.featuredImage);
      if (formData?.gallery) formData.gallery.forEach(url => { if (url) urlsSet.add(url); });
      if (formData?.itinerary) {
        formData.itinerary.forEach(day => {
          if (day.image) urlsSet.add(day.image);
          if (typeof day.pickup === 'object' && day.pickup?.image) {
            urlsSet.add(day.pickup.image);
          }
        });
      }
      if (formData?.seo?.ogImage) urlsSet.add(formData.seo.ogImage);

      // 3. Scan posts from Firestore
      const postsSnap = await getDocs(collection(db, 'posts'));
      postsSnap.docs.forEach(doc => {
        const data = doc.data();
        if (data.featuredImage) urlsSet.add(data.featuredImage);
        if (data.gallery) {
          (data.gallery as string[]).forEach(url => { if (url) urlsSet.add(url); });
        }
        if (data.seo?.ogImage) urlsSet.add(data.seo.ogImage);
      });

      const cleanUrls = Array.from(urlsSet).filter(url => 
        url && (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('/'))
      );
      setGalleryUrls(cleanUrls);
    } catch (err) {
      console.error("Error building media gallery list:", err);
    } finally {
      setLoadingGallery(false);
    }
  };

  const filteredGalleryUrls = useMemo(() => {
    let result = galleryUrls;
    
    // 1. Tab filtering
    if (galleryFilterTab === 'unsplash') {
      result = result.filter(url => url.toLowerCase().includes('unsplash') || url.toLowerCase().includes('picsum'));
    } else if (galleryFilterTab === 'imgbb') {
      result = result.filter(url => url.toLowerCase().includes('ibb.co'));
    } else if (galleryFilterTab === 'other') {
      result = result.filter(url => !url.toLowerCase().includes('unsplash') && !url.toLowerCase().includes('picsum') && !url.toLowerCase().includes('ibb.co'));
    }

    // 2. Keyword Search filtering
    if (gallerySearch.trim()) {
      const q = gallerySearch.toLowerCase();
      result = result.filter(url => url.toLowerCase().includes(q));
    }

    return result;
  }, [galleryUrls, galleryFilterTab, gallerySearch]);

  const handleToggleSelectImage = (url: string) => {
    if (isMultiSelect) {
      if (gallerySelected.includes(url)) {
        setGallerySelected(prev => prev.filter(u => u !== url));
      } else {
        setGallerySelected(prev => [...prev, url]);
      }
    } else {
      setGallerySelected([url]);
    }
  };

  const handleConfirmPickImages = () => {
    if (galleryCallback && gallerySelected.length > 0) {
      galleryCallback(gallerySelected);
    }
    setIsGalleryOpen(false);
  };

  const CompanyProfile = ({ userData, isAdminEdit = false }: { userData: UserProfile, isAdminEdit?: boolean }) => {
    const [profile, setProfile] = useState<UserProfile>(userData);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
      setProfile(userData);
    }, [userData]);

    const handleSave = async (e: React.FormEvent) => {
      e.preventDefault();
      setSaving(true);
      try {
        await updateDoc(doc(db, 'users', profile.uid), {
          companyName: profile.companyName || '',
          publicEmail: profile.publicEmail || '',
          phoneNumber: profile.phoneNumber || '',
          website: profile.website || '',
          instagramUrl: profile.instagramUrl || '',
          facebookUrl: profile.facebookUrl || '',
          twitterUrl: profile.twitterUrl || '',
          tiktokUrl: profile.tiktokUrl || '',
          updatedAt: serverTimestamp()
        });
        alert("Success: Profile updated!");
        if (isAdminEdit && !profile.uid.includes(currentUserProfile?.uid || '')) {
           // If admin is editing a partner, we might want to refresh the selectedPartner
           setSelectedPartner({...profile});
        }
      } catch (err) {
        console.error(err);
        alert("Error: Failed to update profile.");
      } finally {
        setSaving(false);
      }
    };

    return (
      <div className="space-y-8">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Edit Profile Information</h2>
          <p className="text-gray-500 font-medium tracking-tight">Public brand details and direct contact channels.</p>
        </div>

        <form onSubmit={handleSave} className="space-y-6">
          <div className="bg-white rounded-[10px] border border-gray-100 shadow-sm p-8 space-y-8">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
               <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Display Name</label>
                <div className="px-4 py-3 bg-gray-50 rounded-2xl text-sm font-bold text-gray-500 border border-transparent">
                  {profile.displayName}
                </div>
                <p className="text-[10px] text-gray-400 px-1 mt-1">Primary name is managed by system</p>
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Email Address</label>
                <div className="px-4 py-3 bg-gray-50 rounded-2xl text-sm font-bold text-gray-500 border border-transparent">
                  {profile.email}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Company / Brand Name</label>
                <input
                  type="text"
                  value={profile.companyName || ''}
                  onChange={e => setProfile({...profile, companyName: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="Official Brand Name"
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Public / Support Email</label>
                <input
                  type="email"
                  value={profile.publicEmail || ''}
                  onChange={e => setProfile({...profile, publicEmail: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="contact@yourcompany.com"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">WhatsApp / Contact Phone</label>
                <input
                  type="text"
                  value={profile.phoneNumber || ''}
                  onChange={e => setProfile({...profile, phoneNumber: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="+62 8..."
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Official Website</label>
                <input
                  type="url"
                  value={profile.website || ''}
                  onChange={e => setProfile({...profile, website: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="https://www.yourwebsite.com"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Instagram</label>
                <input
                  type="text"
                  value={profile.instagramUrl || ''}
                  onChange={e => setProfile({...profile, instagramUrl: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="@handle"
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Facebook</label>
                <input
                  type="url"
                  value={profile.facebookUrl || ''}
                  onChange={e => setProfile({...profile, facebookUrl: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="URL"
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">TikTok</label>
                <input
                  type="text"
                  value={profile.tiktokUrl || ''}
                  onChange={e => setProfile({...profile, tiktokUrl: e.target.value})}
                  className="w-full bg-gray-50 border-gray-100 hover:border-gray-200 rounded-2xl py-3 px-4 text-sm font-bold focus:ring-2 focus:ring-primary/20 transition-all focus:outline-none"
                  placeholder="@handle"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-4">
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-lg font-semibold text-xs transition-colors disabled:opacity-50 cursor-pointer"
            >
              {saving ? "Saving Changes..." : "Update Profile"}
            </button>
          </div>
        </form>
      </div>
    );
  };
  const [bookings, setBookings] = useState<Booking[]>([]);
  
  // Auto-complete bookings logic: Mark confirmed bookings as completed 1 day after the tour date
  useEffect(() => {
    if (!bookings.length || !currentUserProfile) return;

    // Only Admin can perform bulk auto-completes to avoid client-side update storms
    // But suppliers should also see their bookings auto-complete for their own view
    const now = new Date();
    
    // Find segments that are ready to be marked as completed
    const readyToComplete = bookings.filter(b => {
      if (b.status !== 'confirmed') return false;
      try {
        const tourDate = parseISO(b.date);
        const completionDate = addDays(tourDate, 1);
        return isBefore(completionDate, now);
      } catch (e) {
        return false;
      }
    });

    if (readyToComplete.length > 0) {
      readyToComplete.forEach(async (b) => {
        try {
          await updateDoc(doc(db, 'bookings', b.id), {
            status: 'completed',
            updatedAt: serverTimestamp()
          });
        } catch (error) {
          // Ignore errors if they happen due to permission issues or concurrent updates
        }
      });
    }
  }, [bookings, currentUserProfile]);

  const [searchParams] = useSearchParams();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [urgencyPoints, setUrgencyPoints] = useState<UrgencyPoint[]>([]);
  const [nfcTargetBookingId, setNfcTargetBookingId] = useState<string>(() => {
    return typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('b') ||
          new URLSearchParams(window.location.search).get('bid') ||
          ''
      : '';
  });
  const [nfcTargetSlotIndex, setNfcTargetSlotIndex] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const g = Number(new URLSearchParams(window.location.search).get('g') || '1');
      return Number.isFinite(g) && g >= 1 ? Math.floor(g) : 1;
    }
    return 1;
  });
  const [nfcTargetPhysicalBandId, setNfcTargetPhysicalBandId] = useState<string>('');
  const [nfcTargetUid, setNfcTargetUid] = useState<string>('');
  const [bookingInitialNfcFilter, setBookingInitialNfcFilter] = useState<'all' | 'written' | 'not_written'>('all');
  const [bookingNfcFilterToken, setBookingNfcFilterToken] = useState<number>(0);
  const [bookingAutoWriteId, setBookingAutoWriteId] = useState<string>('');
  const [openAddBandModalToken, setOpenAddBandModalToken] = useState<number>(0);
  const [pendingDeleteTarget, setPendingDeleteTarget] = useState<DeleteRequestTarget | null>(null);
  const hasExplicitMenuParamRef = useRef(
    typeof window !== 'undefined' && Boolean(new URLSearchParams(window.location.search).get('menu'))
  );
  const hasAppliedDefaultRoleMenuRef = useRef(false);
  
  const [activeMenu, setActiveMenu] = useState<MenuId>(() => {
    if (typeof window !== 'undefined') {
      const menuParam = new URLSearchParams(window.location.search).get('menu');
      if (
        menuParam &&
        (isAccountingSectionId(menuParam) ||
          menuParam === 'module-boat' ||
          menuParam === 'module-tour' ||
          menuParam === 'module-watersport' ||
          menuParam === 'module-fnb' ||
          menuParam === 'module-package' ||
          menuParam === 'nfc-station' ||
          menuParam === 'nfc-write' ||
          menuParam === 'nfc-read' ||
          menuParam === 'nfc-bands' ||
          menuParam === 'nfc-activity' ||
          menuParam === 'system-logs' ||
          menuParam === 'bookings' ||
          menuParam === 'agents' ||
          menuParam === 'plugin-pos' ||
          menuParam === 'general-settings')
      ) {
        return menuParam as MenuId;
      }
    }
    return 'dashboard';
  });
  const [expandedMenu, setExpandedMenu] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const menuParam = new URLSearchParams(window.location.search).get('menu');
      if (
        menuParam === 'nfc-station' ||
        menuParam === 'nfc-write' ||
        menuParam === 'nfc-read' ||
        menuParam === 'nfc-bands' ||
        menuParam === 'nfc-activity'
      ) {
        return 'nfc-hub';
      }
      if (menuParam === 'bookings') return 'operations';
      if (menuParam === 'system-logs') return null;
    }
    return 'overview';
  });
  const [tourSupplierFilter, setTourSupplierFilter] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('basic');
  const [isSidebarOpen, setIsSidebarOpen] = useState(
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    const menuParam = searchParams.get('menu');
    const bParam = searchParams.get('b') || searchParams.get('bid');
    const gParam = Number(searchParams.get('g') || '1');
    if (
      menuParam &&
      (isAccountingSectionId(menuParam) ||
        menuParam === 'module-boat' ||
        menuParam === 'module-tour' ||
        menuParam === 'module-watersport' ||
        menuParam === 'module-fnb' ||
        menuParam === 'module-package' ||
        menuParam === 'agents' ||
        menuParam === 'plugin-pos' ||
        menuParam === 'general-settings')
    ) {
      setActiveMenu(menuParam as MenuId);
      setExpandedMenu(null);
    } else if (
      menuParam === 'nfc-station' ||
      menuParam === 'nfc-write' ||
      menuParam === 'nfc-read' ||
      menuParam === 'nfc-bands' ||
      menuParam === 'nfc-activity'
    ) {
      setActiveMenu(menuParam as MenuId);
      setExpandedMenu('nfc-hub');
    } else if (menuParam === 'bookings') {
      setActiveMenu('bookings');
      setExpandedMenu('operations');
    } else if (menuParam === 'system-logs') {
      setActiveMenu('system-logs');
      setExpandedMenu(null);
    }
    if (bParam) setNfcTargetBookingId(bParam);
    if (Number.isFinite(gParam) && gParam >= 1) setNfcTargetSlotIndex(Math.floor(gParam));
  }, [searchParams]);

  const [viewAsRole, setViewAsRole] = useState<NormalizedRole | null>(null);
  const [showClassicDashboard, setShowClassicDashboard] = useState(false);
  const [posPreselectedBandId, setPosPreselectedBandId] = useState<string>('');

  const realRole = useMemo(
    () => normalizeRole(currentUserProfile?.role, currentUserProfile?.email),
    [currentUserProfile?.role, currentUserProfile?.email]
  );
  const canSwitchRoleView = isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email);
  const availableRoleViews: { id: NormalizedRole; label: string }[] = useMemo(() => {
    if (isBossRole(currentUserProfile?.role, currentUserProfile?.email)) {
      return [
        { id: 'boss', label: 'Superadmin' },
        { id: 'manager', label: 'Manager' },
        { id: 'reservation', label: 'Reservation' },
        { id: 'accounting', label: 'Accounting' },
        { id: 'field', label: 'Field' },
        { id: 'operator', label: 'Operator' },
        { id: 'counter', label: 'Counter (POS)' },
        { id: 'tour_staff', label: 'Tour / Package Staff' },
        { id: 'watersport_staff', label: 'Water Sport Staff' },
        { id: 'boat_staff', label: 'Boat Staff' },
        { id: 'fnb_staff', label: 'F&B Staff' },
        { id: 'band_admin', label: 'Band Admin' },
      ];
    }
    if (canSwitchRoleView) {
      return [
        { id: 'manager', label: 'Manager' },
        { id: 'reservation', label: 'Reservation' },
        { id: 'accounting', label: 'Accounting' },
        { id: 'field', label: 'Field' },
        { id: 'operator', label: 'Operator' },
        { id: 'counter', label: 'Counter (POS)' },
        { id: 'tour_staff', label: 'Tour / Package Staff' },
        { id: 'watersport_staff', label: 'Water Sport Staff' },
        { id: 'boat_staff', label: 'Boat Staff' },
        { id: 'fnb_staff', label: 'F&B Staff' },
        { id: 'band_admin', label: 'Band Admin' },
      ];
    }
    return [];
  }, [currentUserProfile?.role, currentUserProfile?.email, canSwitchRoleView]);

  const effectiveRole: NormalizedRole = useMemo(() => {
    if (!canSwitchRoleView || !viewAsRole) return realRole;
    if (!availableRoleViews.some((v) => v.id === viewAsRole)) return realRole;
    return viewAsRole;
  }, [canSwitchRoleView, viewAsRole, realRole, availableRoleViews]);

  const {
    isOnline: isAdminOnline,
    pendingCount: offlinePendingCount,
    isSyncing: isOfflineSyncing,
    syncNow: syncOfflineOpsNow,
  } = useOfflineOpsSync(bookings);

  // Keep offline wristband snapshot fresh for Field, Redeem Station, and POS
  useEffect(() => {
    if (wristbands.length > 0) {
      cacheActiveWristbands(wristbands);
    }
  }, [wristbands]);

  const [rbacVersion, setRbacVersion] = useState(0);

  // Sync live configurable RBAC matrix from Firestore settings/rbac_config
  useEffect(() => {
    const unsubRbac = onSnapshot(
      doc(db, 'settings', 'rbac_config'),
      (snap) => {
        if (snap.exists() && snap.data()?.matrix) {
          setActiveRbacMatrix(snap.data().matrix);
          setRbacVersion((v) => v + 1);
        }
      },
      () => {
        // Fallback to cached/default RBAC matrix if settings doc is not readable
      }
    );
    const handleLocalRbacUpdate = () => setRbacVersion((v) => v + 1);
    window.addEventListener('caspla-rbac-updated', handleLocalRbacUpdate);
    return () => {
      unsubRbac();
      window.removeEventListener('caspla-rbac-updated', handleLocalRbacUpdate);
    };
  }, []);

  // Auto-route to the role's default operational view when no explicit ?menu= is provided or if current menu is forbidden
  useEffect(() => {
    if (!currentUserProfile) return;
    if (!hasAppliedDefaultRoleMenuRef.current) {
      hasAppliedDefaultRoleMenuRef.current = true;
      if (!hasExplicitMenuParamRef.current) {
        const defMenu = getDefaultMenuForRole(currentUserProfile.role, currentUserProfile.email) as MenuId;
        setActiveMenu(defMenu);
        if (defMenu === 'nfc-read' || defMenu === 'nfc-write' || defMenu === 'nfc-station') setExpandedMenu('nfc-hub');
      }
    }
    const isPreviewingOtherRole = Boolean(viewAsRole && viewAsRole !== realRole);
    const targetForCheck = isPreviewingOtherRole ? effectiveRole : currentUserProfile;
    const emailForCheck = isPreviewingOtherRole ? undefined : currentUserProfile.email;
    if (!canAccessMenu(activeMenu, targetForCheck, emailForCheck)) {
      const fallback = getDefaultMenuForRole(
        isPreviewingOtherRole ? effectiveRole : currentUserProfile.role,
        emailForCheck
      ) as MenuId;
      setActiveMenu(fallback);
      if (fallback === 'nfc-read' || fallback === 'nfc-write' || fallback === 'nfc-station') setExpandedMenu('nfc-hub');
    }
  }, [currentUserProfile, activeMenu, rbacVersion, viewAsRole, realRole, effectiveRole]);

  // --- PROGRESSIVE WEB APP & NOTIFICATION STATES ---
  const [inAppNotifications, setInAppNotifications] = useState<{
    id: number;
    title: string;
    body: string;
    url: string;
    read: boolean;
    createdAt: Date;
  }[]>([]);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [notificationPermissionGranted, setNotificationPermissionGranted] = useState(
    'Notification' in window ? Notification.permission === 'granted' : false
  );
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallable, setIsInstallable] = useState(false);

  const isInitialBookingsLoaded = useRef(false);
  const isInitialInquiriesLoaded = useRef(false);

  useEffect(() => {
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setIsInstallable(true);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
  }, []);

  const handleInstallApp = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    console.log(`PWA installment selection: ${outcome}`);
    setDeferredPrompt(null);
    setIsInstallable(false);
  };

  const requestNotificationPermission = async () => {
    if (!('Notification' in window)) {
      console.warn("Notifications are not supported in this browser.");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermissionGranted(permission === 'granted');
      if (permission === 'granted') {
        triggerPWSNotification(
          "Alerts Enabled!",
          "Excellent! You will now receive high-priority desktop & mobile notifications for booking inquiries."
        );
      }
    } catch (err) {
      console.error("Error setting notification permission:", err);
    }
  };

  const triggerPWSNotification = (title: string, body: string, url: string = '/admin') => {
    // 1. Play alert chime
    try {
      const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-600.wav');
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          console.warn("Audio chime autoplay postponed until click gesture:", err);
        });
      }
    } catch (err) {
      console.warn("Audio chime autoplay postponed until click gesture:", err);
    }

    // 2. Dispatch a system notification
    if ('Notification' in window && Notification.permission === 'granted') {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready.then((reg) => {
          reg.showNotification(title, {
            body,
            icon: 'https://i.ibb.co.com/20xQH0xN/android-chrome-512x512.png',
            badge: 'https://i.ibb.co.com/20xQH0xN/android-chrome-512x512.png',
            vibrate: [200, 100, 200],
            data: { url }
          } as any);
        }).catch(() => {
          new Notification(title, { body });
        });
      } else {
        new Notification(title, { body });
      }
    }

    // 3. Keep in-app feed updated
    setInAppNotifications(prev => [
      { id: Date.now(), title, body, url, read: false, createdAt: new Date() },
      ...prev
    ]);
  };

  const [isUploading, setIsUploading] = useState(false);
  const [isAiBuilding, setIsAiBuilding] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [showAiModal, setShowAiModal] = useState(false);
  const [showCopyModal, setShowCopyModal] = useState(false);
  const [selectedCopySourceTourId, setSelectedCopySourceTourId] = useState('');
  const [copyPackages, setCopyPackages] = useState(true);
  const [copyInclusions, setCopyInclusions] = useState(true);
  const [copyFaqs, setCopyFaqs] = useState(true);
  const [copyImportantInfo, setCopyImportantInfo] = useState(true);
  const [copyHighlights, setCopyHighlights] = useState(false);
  const [copyItinerary, setCopyItinerary] = useState(false);
  const [aiGenMode, setAiGenMode] = useState<'complete' | 'partial'>('complete');
  const [commSettings, setCommSettings] = useState<CommunicationSettings | null>(null);
  const [siteSettings, setSiteSettings] = useState<SiteSettings | null>(null);
  const [selectedPartner, setSelectedPartner] = useState<UserProfile | null>(null);
  
  // Shared Booking State for Detail Modal
  const [globalSelectedBooking, setGlobalSelectedBooking] = useState<Booking | null>(null);
  const [originalBooking, setOriginalBooking] = useState<Booking | null>(null);
  const [isBookingDetailOpen, setIsBookingDetailOpen] = useState(false);
  const [isEditingTrip, setIsEditingTrip] = useState(false);
  const [bookingDetailFocusField, setBookingDetailFocusField] = useState<'date' | null>(null);
  const [isAssignOpen, setIsAssignOpen] = useState(false);
  const [assignBooking, setAssignBooking] = useState<Booking | null>(null);
  const [guideAssignSearch, setGuideAssignSearch] = useState('');
  const [allGuides, setAllGuides] = useState<Guide[]>([]);
  const [newNote, setNewNote] = useState('');
  const [loadingStates, setLoadingStates] = useState({
    updatingBooking: false,
    deletingBooking: false,
    addingNote: false,
    assigningGuide: false,
    statusUpdating: false,
    sendingWA: false,
  });

  const [formData, setFormData] = useState<Partial<Tour>>({
    title: '',
    slug: '',
    description: '',
    categoryId: '',
    tourTypeId: '',
    locationId: '',
    location: '',
    duration: '',
    regularPrice: 0,
    discountPrice: 0,
    cogsIDR: 0,
    gallery: [],
    featuredImage: '',
    highlights: [],
    inclusions: [],
    redeemableItems: [],
    exclusions: [],
    itinerary: [],
    infoSections: [],
    languages: [],
    packages: [],
    addOnIds: [],
    transportIds: [],
    meetingPoint: '',
    labelIds: [],
    imageLabelId: '',
    belowTitleLabelId: '',
    priceLabelId: '',
    faqs: [],
    locationMapUrl: '',
    importantInfo: '',
    supplierId: '',
    supplierName: '',
    status: 'draft'
  });

  const [highlightsText, setHighlightsText] = useState('');
  const [inclusionsText, setInclusionsText] = useState('');
  const [exclusionsText, setExclusionsText] = useState('');
  const [languagesText, setLanguagesText] = useState('');
  
  const handleAiGenerate = async () => {
    if (!aiPrompt.trim()) return;
    setIsAiBuilding(true);
    try {
      const data = await generateTourData(aiPrompt, commSettings?.geminiApiKey);
      const generatedSlug = (data.title || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      if (aiGenMode === 'complete') {
        setFormData(prev => ({
          ...prev,
          title: data.title,
          slug: prev.slug || generatedSlug,
          location: prev.location || 'Bali, Indonesia',
          regularPrice: prev.regularPrice || 75,
          description: data.description,
          duration: data.duration,
          highlights: data.highlights || [],
          inclusions: data.inclusions || [],
          exclusions: data.exclusions || [],
          itinerary: (data.itinerary || []).map(item => ({
            day: item.day,
            title: item.title,
            description: item.description
          })),
          importantInfo: data.importantInfo || ''
        }));
      } else {
        // partial update: only replace tour description, highlights, inclusions, exclusions
        setFormData(prev => ({
          ...prev,
          description: data.description,
          highlights: data.highlights || [],
          inclusions: data.inclusions || [],
          exclusions: data.exclusions || [],
          importantInfo: data.importantInfo || prev.importantInfo || ''
        }));
      }
      setHighlightsText((data.highlights || []).join('\n'));
      setInclusionsText((data.inclusions || []).join('\n'));
      setExclusionsText((data.exclusions || []).join('\n'));
      setShowAiModal(false);
      setAiPrompt('');
      alert("Success! Tour content generated by AI. Please review and save.");
    } catch (error: any) {
      console.error("AI Generation Error:", error);
      alert(error.message || "Failed to generate tour content. Please try again.");
    } finally {
      setIsAiBuilding(false);
    }
  };

  const handleFastCopyContent = () => {
    if (!selectedCopySourceTourId) {
      alert("Please select a source tour first.");
      return;
    }
    const sourceTour = tours.find(t => t.id === selectedCopySourceTourId);
    if (!sourceTour) {
      alert("Selected source tour not found.");
      return;
    }

    setFormData(prev => {
      const updated = { ...prev };
      
      if (copyPackages && sourceTour.packages) {
        updated.packages = sourceTour.packages.map(pkg => ({
          ...pkg,
          name: pkg.name || ""
        }));
      }
      
      if (copyInclusions) {
        updated.inclusions = [...(sourceTour.inclusions || [])];
        updated.exclusions = [...(sourceTour.exclusions || [])];
        setInclusionsText((sourceTour.inclusions || []).join('\n'));
        setExclusionsText((sourceTour.exclusions || []).join('\n'));
      }
      
      if (copyFaqs) {
        updated.faqs = sourceTour.faqs ? sourceTour.faqs.map(faq => ({ ...faq })) : [];
      }
      
      if (copyImportantInfo) {
        updated.importantInfo = sourceTour.importantInfo || '';
      }
      
      if (copyHighlights && sourceTour.highlights) {
        updated.highlights = [...(sourceTour.highlights || [])];
        setHighlightsText((sourceTour.highlights || []).join('\n'));
      }
      
      if (copyItinerary && sourceTour.itinerary) {
        updated.itinerary = sourceTour.itinerary ? sourceTour.itinerary.map(item => ({ ...item })) : [];
      }
      
      return updated;
    });

    setShowCopyModal(false);
    alert(`Successfully copied selected elements from "${sourceTour.title}"! Remember to save or publish the tour.`);
  };

  const [expandedPackages, setExpandedPackages] = useState<number[]>([]);
  const [expandedItinerary, setExpandedItinerary] = useState<number[]>([]);

  useEffect(() => {
    if (!editingId && formData.title) {
        const generatedSlug = formData.title
            .toLowerCase()
            .replace(/[^\w\s-]/g, '') // Remove non-alphanumeric except space and dash
            .replace(/\s+/g, '-') // Replace spaces with dashes
            .replace(/-+/g, '-') // Remove consecutive dashes
            .trim();
        setFormData(prev => ({ ...prev, slug: generatedSlug }));
    }
  }, [formData.title, editingId]);

  useEffect(() => {
    let unsubUserProfile: (() => void) | null = null;
    let loggedSessionForUid: string | null = null;

    const unsubscribe = auth.onAuthStateChanged((user) => {
      if (unsubUserProfile) {
        unsubUserProfile();
        unsubUserProfile = null;
      }

      if (!user) {
        loggedSessionForUid = null;
        setCurrentUserProfile(null);
        setIsAuthorized(false);
        navigate('/login');
        return;
      }

      const userRef = doc(db, 'users', user.uid);
      const adminEmailRaw = (import.meta.env.VITE_ADMIN_EMAIL || 'baliadventours@gmail.com').trim().toLowerCase();
      const masterEmails = new Set([adminEmailRaw, 'baliadventours@gmail.com', 'admin@tripbone.com', 'kuotabox@gmail.com']);
      const lowerEmail = (user.email || '').trim().toLowerCase();

      unsubUserProfile = onSnapshot(
        userRef,
        async (snap) => {
          try {
            let userData = snap.exists() ? (snap.data() as UserProfile) : undefined;
            let userRole = userData?.role;

            // Check if a pre-assigned role exists by email when user logs in for the first time or is still set to 'customer'
            if (lowerEmail && (!userRole || userRole === 'customer') && !masterEmails.has(lowerEmail)) {
              try {
                const emailQuery = query(collection(db, 'users'), where('email', '==', lowerEmail));
                const emailSnap = await getDocs(emailQuery);
                const preAssignedDoc = emailSnap.docs.find(
                  (d) => d.id !== user.uid && d.data()?.role && d.data()?.role !== 'customer'
                );
                if (preAssignedDoc) {
                  const preData = preAssignedDoc.data();
                  const mergedProfile = {
                    uid: user.uid,
                    email: user.email || lowerEmail,
                    displayName: userData?.displayName || preData.displayName || user.displayName || lowerEmail.split('@')[0],
                    role: preData.role,
                    status: preData.status || 'active',
                    ...(preData.useCustomPermissions !== undefined ? { useCustomPermissions: preData.useCustomPermissions } : {}),
                    ...(Array.isArray(preData.customPermissions) ? { customPermissions: preData.customPermissions } : {}),
                    updatedAt: serverTimestamp(),
                  };
                  await setDoc(userRef, mergedProfile, { merge: true });
                  await deleteDoc(doc(db, 'users', preAssignedDoc.id)).catch(() => {});
                  userRole = preData.role;
                  userData = { ...(userData || {}), ...mergedProfile } as UserProfile;
                }
              } catch (preErr) {
                console.warn('Pre-assigned email lookup skipped:', preErr);
              }
            }

            // Auto-upgrade master admin emails to Boss (Superadmin) if not explicitly assigned another staff role
            if (lowerEmail && masterEmails.has(lowerEmail) && (!userRole || userRole === 'customer' || userRole === 'admin')) {
              const profileData = {
                email: user.email || '',
                displayName: userData?.displayName || user.displayName || 'Boss',
                role: 'boss' as const,
                updatedAt: serverTimestamp(),
              };
              await setDoc(userRef, profileData, { merge: true });
              userRole = 'boss';
              userData = { ...(userData || {}), uid: user.uid, ...profileData } as UserProfile;
            } else if (userData) {
              userData = { ...userData, uid: user.uid };
            } else if (lowerEmail && masterEmails.has(lowerEmail)) {
              userRole = 'boss';
              userData = { uid: user.uid, email: user.email || '', displayName: user.displayName || 'Boss', role: 'boss' } as UserProfile;
            }

            if (isRedeemOnlyStaffRole(userRole, user.email)) {
              setIsAuthorized(false);
              navigate('/redeem', { replace: true });
              return;
            }

            if (isStaffDashboardRole(userRole, user.email)) {
              const resolvedProfile =
                userData ||
                ({
                  uid: user.uid,
                  email: user.email || '',
                  displayName: user.displayName || 'Staff',
                  role: (userRole || 'boss') as UserProfile['role'],
                } as UserProfile);
              setCurrentUserProfile(resolvedProfile);
              setIsAuthorized(true);
              if (loggedSessionForUid !== user.uid) {
                loggedSessionForUid = user.uid;
                logSystemEvent({
                  category: 'auth',
                  action: 'Dashboard Session Opened',
                  entityType: 'users',
                  entityId: user.uid,
                  summary: `${resolvedProfile.displayName || user.email} entered Operations Console (${normalizeRole(resolvedProfile.role, user.email)})`,
                  actorProfile: resolvedProfile,
                });
              }
            } else {
              console.warn("Unauthorized access attempt to dashboard", user.email);
              setIsAuthorized(false);
              navigate('/');
            }
          } catch (err) {
            console.error("Error verifying admin status:", err);
            setIsAuthorized(false);
            navigate('/');
          }
        },
        (err) => {
          console.error("Error subscribing to user profile:", err);
          setIsAuthorized(false);
          navigate('/');
        }
      );
    });

    return () => {
      if (unsubUserProfile) unsubUserProfile();
      unsubscribe();
    };
  }, [navigate]);

  useEffect(() => {
    if (isAuthorized !== true || !currentUserProfile) return;
    
    const isSupplier = currentUserProfile.role === 'supplier';
    const isAgent = currentUserProfile.role === 'agent';

    // Tours Query (avoid orderBy on global staff query so tours without createdAt are never silently omitted)
    let toursQuery;
    if (isSupplier) {
      toursQuery = query(collection(db, 'tours'), where('supplierId', '==', currentUserProfile.uid));
    } else if (isAgent) {
      toursQuery = query(collection(db, 'tours'), where('status', 'in', ['published', 'active']));
    } else {
      toursQuery = collection(db, 'tours');
    }
    
    let unsubToursFallback: (() => void) | null = null;
    let unsubBookingsFallback: (() => void) | null = null;
    let unsubGuidesFallback: (() => void) | null = null;

    const sortToursDesc = (list: Tour[]) =>
      list.sort((a: any, b: any) => {
        const ta = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt || 0).getTime();
        const tb = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt || 0).getTime();
        return tb - ta;
      });

    const unsubscribe = onSnapshot(toursQuery, (snapshot) => {
      setTours(sortToursDesc(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Tour))));
    }, (error) => {
      console.warn("Tours snapshot error:", error);
      if (error.code === 'permission-denied') {
        handleFirestoreError(error, OperationType.LIST, 'tours');
      }
      if (isSupplier) {
        if (unsubToursFallback) unsubToursFallback();
        unsubToursFallback = onSnapshot(query(collection(db, 'tours'), where('supplierId', '==', currentUserProfile.uid)), (snap) => {
          setTours(sortToursDesc(snap.docs.map(d => ({ id: d.id, ...d.data() } as Tour))));
        }, (err) => handleFirestoreError(err, OperationType.LIST, 'tours-fallback'));
      } else if (isAgent) {
        if (unsubToursFallback) unsubToursFallback();
        unsubToursFallback = onSnapshot(query(collection(db, 'tours'), where('status', 'in', ['published', 'active'])), (snap) => {
          setTours(sortToursDesc(snap.docs.map(d => ({ id: d.id, ...d.data() } as Tour))));
        }, (err) => handleFirestoreError(err, OperationType.LIST, 'tours-fallback'));
      }
    });

    // Bookings Query (avoid orderBy on global staff query so bookings without date are never silently omitted)
    let bookingsQuery;
    if (isSupplier) {
      bookingsQuery = query(collection(db, 'bookings'), where('supplierId', '==', currentUserProfile.uid));
    } else if (isAgent) {
      bookingsQuery = query(collection(db, 'bookings'), where('userId', '==', currentUserProfile.uid));
    } else {
      bookingsQuery = collection(db, 'bookings');
    }

    const unsubscribeBookings = onSnapshot(bookingsQuery, (snapshot) => {
      const simNames = ['lucas dubois', 'oliver bennett', 'hannah müller', 'hannah mueller', 'mia anderson', 'alex rivera'];
      const simEmails = new Set(['oliver.bennett@ukmail.co.uk', 'hannah.mueller@berlin.de', 'lucas.dubois@paris.fr', 'mia.anderson@sydney.au', 'alex.rivera@traveler.io']);
      const validBookingsList: Booking[] = [];
      snapshot.docs.forEach((d) => {
        const b = { ...(d.data() as Omit<Booking, 'id'>), id: d.id } as Booking;
        const em = String(b.customerData?.email || '').trim().toLowerCase();
        const nm = String(b.customerData?.fullName || '').trim().toLowerCase();
        if (simEmails.has(em) || simNames.some((n) => nm.includes(n)) || d.id.toLowerCase().includes('8rti3w')) {
          if (canDirectDelete(currentUserProfile.role, currentUserProfile.email)) {
            deleteDoc(doc(db, 'bookings', d.id)).catch(() => {});
            deleteDoc(doc(db, 'rfid_wristbands', `rfid_${d.id}`)).catch(() => {});
            deleteDoc(doc(db, 'accounting_entries', `je_${d.id}`)).catch(() => {});
            deleteDoc(doc(db, 'accounting_transactions', `tx_in_${d.id}`)).catch(() => {});
            deleteDoc(doc(db, 'accounting_transactions', `tx_comm_${d.id}`)).catch(() => {});
            deleteDoc(doc(db, 'accounting_bills', `bill_comm_${d.id}`)).catch(() => {});
          }
        } else {
          validBookingsList.push(b);
        }
      });
      validBookingsList.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      setBookings(validBookingsList);

      if (isInitialBookingsLoaded.current) {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const booking = change.doc.data() as Booking;
            const tourTitle = booking.tourTitle || "Selected Tour Activity";
            const customerName = booking.customerData?.fullName || "A Customer";
            triggerPWSNotification(
              "New Booking Received!",
              `${customerName} just booked "${tourTitle}". Click to view details.`,
              '/admin'
            );
          }
        });
      } else {
        isInitialBookingsLoaded.current = true;
      }
    }, (error) => {
       console.warn("Bookings snapshot error:", error);
       if (error.code === 'permission-denied') {
         handleFirestoreError(error, OperationType.LIST, 'bookings');
       }
       if (isSupplier) {
         if (unsubBookingsFallback) unsubBookingsFallback();
         unsubBookingsFallback = onSnapshot(query(collection(db, 'bookings'), where('supplierId', '==', currentUserProfile.uid)), (snap) => {
            setBookings(snap.docs.map(d => ({ id: d.id, ...d.data() } as Booking)));
         }, (err) => handleFirestoreError(err, OperationType.LIST, 'bookings-fallback'));
       } else if (isAgent) {
         if (unsubBookingsFallback) unsubBookingsFallback();
         unsubBookingsFallback = onSnapshot(query(collection(db, 'bookings'), where('userId', '==', currentUserProfile.uid)), (snap) => {
            setBookings(snap.docs.map(d => ({ id: d.id, ...d.data() } as Booking)));
         }, (err) => handleFirestoreError(err, OperationType.LIST, 'bookings-fallback'));
       }
    });

    const unsubscribeCategories = onSnapshot(collection(db, 'categories'), (snapshot) => {
      setCategories(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Category)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'categories'));

    const unsubscribeInquiries = onSnapshot(query(collection(db, 'inquiries'), orderBy('createdAt', 'desc')), (snapshot) => {
      const data = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Inquiry));
      setInquiries(data);

      if (isInitialInquiriesLoaded.current) {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const inquiry = change.doc.data() as Inquiry;
            const tourTitle = inquiry.planTitle || inquiry.summary || "Selected Tour Package";
            const customerName = inquiry.userName || "Interested traveler";
            triggerPWSNotification(
              "💬 New Trip Inquiry!",
              `${customerName} registered interest for "${tourTitle}". Click to open inquiries.`,
              '/admin'
            );
          }
        });
      } else {
        isInitialInquiriesLoaded.current = true;
      }
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'inquiries'));

    const unsubscribeTypes = onSnapshot(collection(db, 'tourTypes'), (snapshot) => {
      setTourTypes(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as TourType)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'tourTypes'));

    let unsubscribeUsers = () => {};
    let unsubscribeWristbands = () => {};
    if (!isSupplier && !isAgent) {
      unsubscribeUsers = onSnapshot(collection(db, 'users'), (snapshot) => {
          setUsers(snapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile)));
      }, (error) => handleFirestoreError(error, OperationType.LIST, 'users'));

      unsubscribeWristbands = onSnapshot(
        query(collection(db, 'rfid_wristbands'), limit(1500)),
        (snapshot) => {
          setWristbands(snapshot.docs.map(d => ({ id: d.id, ...(d.data() as Omit<StoredWristbandDoc, 'id'>) })));
        },
        (err) => console.warn('[Admin] rfid_wristbands notice:', err.message)
      );
    }

    const unsubscribeLocations = onSnapshot(collection(db, 'locationMeta'), (snapshot) => {
      setLocations(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as LocationMeta)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'locationMeta'));

    const unsubscribeAddOns = onSnapshot(collection(db, 'globalAddOns'), (snapshot) => {
      setGlobalAddOns(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as AddOn)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'globalAddOns'));

    const unsubscribeTransports = onSnapshot(collection(db, 'globalTransports'), (snapshot) => {
      setGlobalTransports(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as TransportOption)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'globalTransports'));

    const unsubscribeCoupons = onSnapshot(collection(db, 'coupons'), (snapshot) => {
      setCoupons(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Coupon)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'coupons'));

    const unsubscribeUrgency = onSnapshot(collection(db, 'urgencyPoints'), (snapshot) => {
      setUrgencyPoints(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as UrgencyPoint)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'urgencyPoints'));

    // Filter guides based on supplierId if the user is a supplier
    let guidesQuery;
    if (isSupplier) {
      guidesQuery = query(collection(db, 'guides'), where('supplierId', '==', currentUserProfile.uid), orderBy('name', 'asc'));
    } else {
      guidesQuery = query(collection(db, 'guides'), orderBy('name', 'asc'));
    }
    
    const unsubscribeGuides = onSnapshot(
      guidesQuery, 
      (snapshot) => {
        setAllGuides(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Guide)));
      },
      (error) => {
        console.warn("Guides global snapshot error:", error);
        handleFirestoreError(error, OperationType.LIST, 'guides');
        // Fallback for missing indices
        if (isSupplier) {
          if (unsubGuidesFallback) unsubGuidesFallback();
          unsubGuidesFallback = onSnapshot(query(collection(db, 'guides'), where('supplierId', '==', currentUserProfile.uid)), (snap) => {
             setAllGuides(snap.docs.map(d => ({ id: d.id, ...d.data() } as Guide)));
          });
        }
      }
    );

    const unsubscribeLabels = onSnapshot(collection(db, 'tourLabels'), (snapshot) => {
      setLabels(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as TourLabel)));
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'tourLabels'));

    const unsubscribeComm = onSnapshot(doc(db, 'communicationSettings', 'global'), (snap) => {
      if (snap.exists()) {
        setCommSettings(snap.data() as CommunicationSettings);
      }
    }, (error) => handleFirestoreError(error, OperationType.GET, 'communicationSettings/global'));

    const unsubscribeSiteSettings = onSnapshot(doc(db, 'settings', 'general'), (snap) => {
      if (snap.exists()) {
        setSiteSettings(snap.data() as SiteSettings);
      }
    }, (error) => handleFirestoreError(error, OperationType.GET, 'settings/general'));

    return () => {
      unsubscribe();
      if (unsubToursFallback) unsubToursFallback();
      if (unsubBookingsFallback) unsubBookingsFallback();
      if (unsubGuidesFallback) unsubGuidesFallback();
      unsubscribeCategories();
      unsubscribeTypes();
      unsubscribeLocations();
      unsubscribeAddOns();
      unsubscribeTransports();
      unsubscribeCoupons();
      unsubscribeUrgency();
      unsubscribeBookings();
      unsubscribeGuides();
      unsubscribeLabels();
      unsubscribeComm();
      unsubscribeSiteSettings();
      unsubscribeUsers();
      unsubscribeWristbands();
    };
  }, [isAuthorized, currentUserProfile?.uid, currentUserProfile?.role]);

  // Keep open Booking Details drawer synced live with Firestore updates (e.g., NFC Write / Redeem / status changes)
  useEffect(() => {
    if (!isBookingDetailOpen || !globalSelectedBooking || isEditingTrip) return;
    const latest = bookings.find((b) => b.id === globalSelectedBooking.id);
    if (latest && latest !== globalSelectedBooking) {
      setGlobalSelectedBooking(latest);
    }
  }, [bookings, isBookingDetailOpen, isEditingTrip]);

  // Participant pricing recalculation is handled inside BookingDetailModal.tsx when adults/children change,
  // preserving agent/discount/custom gross amounts when opening Edit Booking.

  const { isPluginEnabled, pluginSettings } = usePlugins();
  const canReadSystemLogs = isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email);
  const pendingDeleteRequests = usePendingDeleteRequests(canReadSystemLogs);

  const menuItems = useMemo(() => {
    const isAgent = effectiveRole === 'agent';
    const isField = effectiveRole === 'field' || effectiveRole === 'operator' || effectiveRole === 'tour_operation';
    const targetForMenuCheck =
      viewAsRole && viewAsRole !== realRole
        ? effectiveRole
        : currentUserProfile || effectiveRole;
    const allow = (id: string) => canAccessMenu(id, targetForMenuCheck, currentUserProfile?.email);
    const newInquiriesCount = inquiries.filter(i => i.status === 'new').length || undefined;
    const pendingApprovalsCount = pendingDeleteRequests.length || undefined;

    interface MenuItem {
      id: string;
      label: string;
      icon?: any;
      hidden?: boolean;
      count?: number;
      children?: { id: string; label: string; hidden?: boolean; count?: number }[];
    }

    const items: MenuItem[] = [
      {
        id: 'overview',
        label: 'Overview',
        icon: Layout,
        children: [
          { id: 'dashboard', label: 'Operational Overview', hidden: !allow('dashboard') },
          { id: 'analytics', label: 'Performance Analytics', hidden: !allow('analytics') },
          { id: 'google-analytics', label: 'Google Analytics', hidden: !allow('google-analytics') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'operations',
        label: 'Booking & Operation',
        icon: Briefcase,
        children: [
          {
            id: 'bookings',
            label: isAgent ? 'My Bookings' : isField ? 'Booking List' : 'Booking & Pair',
            hidden: !allow('bookings'),
          },
          { id: 'schedule', label: 'Departure & Calendar', hidden: !allow('schedule') },
          { id: 'plugin-pos', label: 'Beach Club & Pier POS', hidden: !allow('plugin-pos') || !isPluginEnabled('pos') },
          { id: 'plugin-kiosk', label: 'Self-Service Kiosk', hidden: !allow('plugin-kiosk') || !isPluginEnabled('kiosk') },
          { id: 'import-bookings', label: 'Import OTA Bookings', hidden: !allow('import-bookings') },
          { id: 'plugin-ota', label: 'OTA Channel Manager', hidden: !allow('plugin-ota') || !isPluginEnabled('ota') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'nfc-hub',
        label: 'NFC Stock & Control',
        icon: Icons.Radio,
        children: [
          { id: 'nfc-station', label: 'Redeem & Top-Up Station', hidden: !allow('nfc-station') },
          { id: 'nfc-bands', label: 'Band Stock & Lifecycle', hidden: !allow('nfc-bands') },
          { id: 'nfc-activity', label: 'Scan Activity (Day / Month)', hidden: !allow('nfc-activity') },
          { id: 'nfc-read', label: 'Field / Gate Scanner', hidden: !allow('nfc-read') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'catalog-group',
        label: 'Tours & Products',
        icon: Icons.Package,
        children: [
          { id: 'all-tours', label: 'Tours & Packages', hidden: !allow('all-tours') },
          { id: 'inventory-activities', label: 'Watersport & Activities', hidden: !allow('inventory-activities') },
          { id: 'inventory-meals', label: 'Meals & Beach Club F&B', hidden: !allow('inventory-meals') },
          { id: 'inventory-rentals', label: 'Rentals & Fleet', hidden: !allow('inventory-rentals') },
          { id: 'inventory-merchandise', label: 'Merchandise & Souvenirs', hidden: !allow('inventory-merchandise') },
          { id: 'live-inventory', label: 'Live Capacity & Boats', hidden: !allow('live-inventory') },
          { id: 'timeslots', label: 'Departure Time Slots', hidden: !allow('timeslots') },
          { id: 'categories', label: 'Categories', hidden: !allow('categories') },
          { id: 'locations', label: 'Island & Location Zones', hidden: !allow('locations') },
          { id: 'labels', label: 'Labels & Badges', hidden: !allow('labels') },
          { id: 'transports', label: 'Transports & Fastboats', hidden: !allow('transports') },
          { id: 'addons', label: 'Global Add-Ons', hidden: !allow('addons') },
          { id: 'urgency-points', label: 'Urgency Highlights', hidden: !allow('urgency-points') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'finance',
        label: 'Finance & Accounting',
        icon: Calculator,
        children: [
          { id: 'plugin-accounting', label: 'Accounting & Ledger', hidden: !allow('plugin-accounting') },
          { id: 'payouts', label: 'Agent Payouts', hidden: !allow('payouts') },
          { id: 'reports', label: 'Revenue & Settlement Reports', hidden: !allow('reports') },
          { id: 'coupons', label: 'Promo Codes & Vouchers', hidden: !allow('coupons') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'support-crm',
        label: 'Support & CRM',
        icon: Icons.HeartHandshake,
        count: newInquiriesCount,
        children: [
          { id: 'plugin-crm', label: 'Guest & Agent Directory', hidden: !allow('plugin-crm') },
          { id: 'inquiries', label: 'Trip Inquiries', count: newInquiriesCount, hidden: !allow('inquiries') },
          { id: 'tickets', label: 'Support Tickets', hidden: !allow('tickets') },
          { id: 'reviews', label: 'Guest Reviews', hidden: !allow('reviews') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'website-content',
        label: 'Website & Content',
        icon: Globe,
        children: [
          { id: 'blog', label: 'Travel Blog & Articles', hidden: !allow('blog') },
          { id: 'pages', label: 'Static Pages & Policies', hidden: !allow('pages') },
          { id: 'popups-manager', label: 'Promotional Popups', hidden: !allow('popups-manager') },
          { id: 'ai-hub', label: 'Travel FAQ Hub', hidden: !allow('ai-hub') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'user-management',
        label: 'User Management',
        icon: Users,
        children: [
          { id: 'users-admins', label: 'Staff & Access Directory', hidden: !allow('users-admins') },
          { id: 'users-customers', label: 'Customer Database', hidden: !allow('users-customers') },
          { id: 'guides', label: 'Guides, Crew & Drivers', hidden: !allow('guides') },
          { id: 'access-roles', label: 'Access Roles & Permissions', hidden: !allow('access-roles') },
          { id: 'company-profile', label: 'My Company Profile', hidden: !allow('company-profile') },
        ].filter(c => !c.hidden),
      },
      {
        id: 'system-logs',
        label: 'System Logs & Approvals',
        icon: Icons.ShieldAlert,
        count: pendingApprovalsCount,
        hidden: !canReadSystemLogs,
      },
      {
        id: 'settings-group',
        label: 'Settings',
        icon: Settings,
        children: [
          { id: 'general-settings', label: 'General & Currency', hidden: !allow('general-settings') },
          { id: 'ota-settings', label: 'OTA Channels', hidden: !allow('general-settings') },
          { id: 'payment-settings', label: 'Payment Gateways', hidden: !allow('payment-settings') },
          { id: 'communication', label: 'Email & WhatsApp API', hidden: !allow('communication') },
          { id: 'plugin-marketplace', label: 'Module Controller', hidden: !allow('plugin-marketplace') },
          { id: 'backup', label: 'Backup, Restore & Reset', hidden: !isBossRole(currentUserProfile?.role, currentUserProfile?.email) || !allow('backup') },
        ].filter(c => !c.hidden),
      },
    ];

    return items.filter(i => !i.hidden && (i.children ? i.children.length > 0 : true));
  }, [effectiveRole, viewAsRole, realRole, currentUserProfile, pluginSettings, isPluginEnabled, inquiries, pendingDeleteRequests.length, canReadSystemLogs, rbacVersion]);

  const activeMenuItemLabel = useMemo(() => {
    if (isAccountingSectionId(activeMenu)) {
      const sec = ACCOUNTING_NAV_SECTIONS.find((s) => s.id === activeMenu);
      return sec ? `Accounting · ${sec.label}` : 'Accounting';
    }
    const resolvedCategoryKey = resolveCategoryMenuKey(activeMenu);
    if (resolvedCategoryKey) return CATEGORY_MODULE_BY_KEY[resolvedCategoryKey].fullTitle;
    if (activeMenu === 'field-addons') return 'Spot Add-Ons';
    if (activeMenu === 'restaurant-fnb') return 'F&B & Restaurant';
    if (activeMenu === 'fixed-assets') return 'Fixed Assets & Depreciation';
    if (activeMenu === 'bookings') {
      if (effectiveRole === 'agent') return 'My Bookings';
      return 'Booking';
    }
    if (activeMenu === 'plugin-pos') return 'Point of Sales';
    if (activeMenu === 'nfc-station' || activeMenu === 'nfc-read') {
      return 'Band Scanner';
    }
    if (activeMenu === 'nfc-bands' || activeMenu === 'nfc-activity') {
      return 'Wristband';
    }
    if (activeMenu === 'agents' || activeMenu === 'payouts') return 'Agent';
    if (activeMenu === 'schedule') return 'Calendar';
    if (activeMenu === 'live-inventory') return 'Live Capacity';
    if (['users-customers', 'inquiries', 'tickets', 'plugin-crm'].includes(activeMenu)) {
      return 'Guests & Inbox';
    }
    if (activeMenu === 'analytics' || activeMenu === 'google-analytics') {
      return 'Overview';
    }
    if (
      [
        'all-tours',
        'tours',
        'inventory-manager',
        'inventory-activities',
        'inventory-meals',
        'inventory-rentals',
        'inventory-merchandise',
        'categories',
        'tour-types',
        'locations',
        'labels',
        'addons',
        'transports',
        'timeslots',
      ].includes(activeMenu)
    ) {
      return 'Products';
    }
    if (['plugin-accounting', 'reports', 'coupons'].includes(activeMenu)) {
      return 'Accounting';
    }
    if (['blog', 'pages', 'popups-manager', 'reviews', 'ai-hub'].includes(activeMenu)) {
      return 'Website & CMS';
    }
    if (
      [
        'users',
        'users-admins',
        'users-suppliers',
        'users-agents',
        'suppliers',
        'guides',
        'access-roles',
        'company-profile',
      ].includes(activeMenu)
    ) {
      return 'Team & Roles';
    }
    if (activeMenu === 'system-logs') return 'Audit & Approvals';
    if (
      [
        'general-settings',
        'payment-settings',
        'communication',
        'plugin-marketplace',
        'enterprise-plugins',
        'backup',
      ].includes(activeMenu)
    ) {
      return 'Setting';
    }
    if (
      activeMenu === 'dashboard' &&
      currentUserProfile?.role !== 'supplier' &&
      currentUserProfile?.role !== 'agent'
    ) {
      return 'Overview';
    }
    const top = menuItems.find(m => m.id === activeMenu);
    if (top) return top.label;
    const child = menuItems.flatMap(m => m.children || []).find(c => c.id === activeMenu);
    return child?.label || 'Overview';
  }, [menuItems, activeMenu, currentUserProfile?.role, effectiveRole, showClassicDashboard]);

  if (isAuthorized === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-4">
          <Icons.Loader2 className="h-12 w-12 text-primary animate-spin" />
          <p className="text-xs font-black text-gray-400 uppercase tracking-widest">Verifying Admin Access...</p>
        </div>
      </div>
    );
  }

  if (isAuthorized === false) {
    return null;
  }

  const handleAssignToGuide = async (booking: Booking, guide: Guide) => {
    if (currentUserProfile?.role === 'supplier' && guide.supplierId !== currentUserProfile.uid) {
        alert("Action restricted: You can only assign guides you have created.");
        return;
    }
    if (!booking) return;

    setLoadingStates(prev => ({ ...prev, assigningGuide: true }));
    try {
      const tourDoc = await getDoc(doc(db, 'tours', booking.tourId));
      const tour = tourDoc.exists() ? tourDoc.data() as Tour : null;
      
      let message = `*Tour Details Assignment*\n\n`;
      message += `Name of guest: ${booking.customerData?.fullName || 'Guest'}\n`;
      message += `No of guest: ${booking.participants?.adults || 0} Adults, ${booking.participants?.children || 0} Children\n`;
      message += `Pick up address: ${booking.customerData?.pickupAddress || 'N/A'}\n`;
      message += `Guest Whatsapp Number: ${booking.customerData?.phone || 'N/A'}\n`;
      message += `Tour date: ${booking.date}\n`;
      message += `Tours: ${booking.tourTitle}\n`;
      message += `Package Booked: ${booking.packageName}\n`;
      
      if (booking.selectedAddOns && booking.selectedAddOns.length > 0) {
        message += `\n*Add-ons:*\n`;
        booking.selectedAddOns.forEach(addon => {
          message += `- ${addon.name} (x${addon.quantity})\n`;
        });
      }
      
      if (tour && tour.itinerary && tour.itinerary.length > 0) {
         message += `\n*Itinerary:*\n`;
         tour.itinerary.forEach(item => {
           message += `- ${item.title}\n`;
         });
      }

      const enrichedBookingForWhatsApp = {
        ...booking,
        assignedGuideId: guide.id,
        assignedGuideName: guide.name,
        assignedGuideWhatsapp: guide.whatsapp
      };

      // Send Automated WhatsApp via Whapi to Guide
      try {
        await sendCustomWhatsApp(guide.whatsapp, message, enrichedBookingForWhatsApp, true, false);
        console.log(`[WhatsApp] Auto-sent assignment to guide with Manifest PDF: ${guide.name}`);
      } catch (waErr) {
        console.error('[WhatsApp] Failed to auto-send to guide:', waErr);
      }

      // Send Automated WhatsApp via Whapi to Customer
      try {
        const commSettingsSnap = await getDoc(doc(db, 'communicationSettings', 'global'));
        const commSettings = commSettingsSnap.exists() ? commSettingsSnap.data() as CommunicationSettings : null;
        
        let customerMsg = `*Guide Assigned*\n\nHello ${booking.customerData?.fullName || 'Guest'}, we have assigned a guide for your tour "${booking.tourTitle || 'Tour'}" on ${booking.date || 'TBD'}.\n\n*Your Guide:* ${guide.name}\n*Guide WhatsApp:* ${guide.whatsapp}\n\nOur guide will contact you soon for pickup details. Enjoy your trip!`;
        
        if (commSettings?.whatsappTemplates?.guide_assigned?.enabled) {
          const template = commSettings.whatsappTemplates.guide_assigned.message;
          customerMsg = generateBookingMessage(template, {
            ...booking,
            assignedGuideName: guide.name,
            assignedGuideWhatsapp: guide.whatsapp
          });
        }
        
        await sendCustomWhatsApp(booking.customerData?.phone || '', customerMsg, enrichedBookingForWhatsApp, false, true);
        console.log(`[WhatsApp] Auto-sent notification to customer with Tour Voucher PDF: ${booking.customerData?.fullName || 'Guest'}`);
      } catch (waErr) {
        console.error('[WhatsApp] Failed to auto-send to customer:', waErr);
      }

      // Send Email Notification for Guide Assigned
      try {
        await sendBookingEmail('guide_assigned', {
          ...booking,
          assignedGuideName: guide.name,
          assignedGuideWhatsapp: guide.whatsapp
        });
      } catch (emailErr) {
        console.error('Failed to send guide assignment email:', emailErr);
      }

      // Update Booking with assigned guide
      const newLog: BookingLog = {
        timestamp: new Date().toISOString(),
        message: `Guide assigned: ${guide.name} (${guide.whatsapp})`,
        type: 'assignment',
        userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin'
      };

      await updateDoc(doc(db, 'bookings', booking.id), {
        assignedGuideId: guide.id,
        assignedGuideName: guide.name,
        assignedGuideWhatsapp: guide.whatsapp,
        updatedAt: serverTimestamp(),
        logs: [
          ...(booking.logs || []),
          newLog
        ]
      });
      setIsAssignOpen(false);
      setAssignBooking(null);
      alert("Success! Guide assigned and WhatsApp notifications sent via API.");
    } catch (error) {
      console.error(error);
      handleFirestoreError(error, 'update' as any, `bookings/${booking?.id}`);
    } finally {
      setLoadingStates(prev => ({ ...prev, assigningGuide: false }));
    }
  };

  const handlePrintManifest = (booking: Booking) => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) return;

    const primaryColor = siteSettings?.primaryColor || '#10b981';
    const logoUrl = siteSettings?.logoURL;
    const siteName = siteSettings?.siteName || 'Bali Adventours';

    const manifestHtml = `
      <html>
        <head>
          <title>Tour Manifest - ${booking.id.toUpperCase()}</title>
          <style>
            @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap');
            
            :root {
              --primary: ${primaryColor};
              --primary-light: ${primaryColor}15;
              --text-main: #1a1a1a;
              --text-muted: #64748b;
              --border-color: #f1f5f9;
            }

            body { 
              font-family: 'Plus Jakarta Sans', sans-serif; 
              color: var(--text-main); 
              line-height: 1.5; 
              padding: 0; 
              margin: 0; 
              background: #fff; 
            }

            .container { 
              max-width: 900px; 
              margin: 20px auto; 
              padding: 40px;
              border: 1px solid var(--border-color);
              border-radius: 24px;
            }

            .header { 
              display: flex; 
              justify-content: space-between; 
              align-items: flex-start; 
              margin-bottom: 40px; 
            }

            .logo-container { 
              display: flex; 
              flex-direction: column;
              gap: 8px;
            }
            
            .logo-img { height: 48px; width: auto; object-fit: contain; }
            .logo-placeholder { 
                background: var(--primary); 
                color: white; 
                padding: 10px 20px; 
                border-radius: 12px; 
                font-weight: 800; 
                font-size: 18px;
                display: block;
            }
            
            .booking-badge {
                background: var(--primary-light);
                color: var(--primary);
                padding: 6px 12px;
                border-radius: 100px;
                font-size: 11px;
                font-weight: 800;
                text-transform: uppercase;
                letter-spacing: 0.05em;
            }

            .manifest-title-area {
                margin-bottom: 40px;
            }
            .manifest-title-area h1 {
                font-size: 38px;
                font-weight: 800;
                margin: 0;
                letter-spacing: -0.04em;
                color: var(--text-main);
            }
            .manifest-title-area p {
                color: var(--text-muted);
                font-weight: 500;
                margin: 4px 0 0;
                font-size: 16px;
            }

            .main-grid {
                display: grid;
                grid-template-columns: 1.8fr 1.2fr;
                gap: 32px;
            }

            .section { margin-bottom: 24px; }
            .section-label {
                font-size: 10px;
                font-weight: 900;
                color: var(--text-muted);
                text-transform: uppercase;
                letter-spacing: 0.12em;
                margin-bottom: 12px;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .section-label::after {
                content: '';
                flex: 1;
                height: 1px;
                background: var(--border-color);
            }

            .info-card {
                background: #fcfdfe;
                border: 1px solid var(--border-color);
                border-radius: 16px;
                padding: 20px;
            }

            .data-row {
                display: grid;
                grid-template-columns: repeat(2, 1fr);
                gap: 16px;
            }
            .data-item .label {
                font-size: 9px;
                font-weight: 700;
                color: var(--text-muted);
                text-transform: uppercase;
                margin-bottom: 2px;
                display: block;
            }
            .data-item .value {
                font-size: 13px;
                font-weight: 700;
                color: var(--text-main);
                display: block;
            }
            .data-item.full { grid-column: span 2; }

            .pax-summary {
                display: flex;
                gap: 12px;
                margin-top: 16px;
            }
            .pax-pill {
                background: #fff;
                border: 1px solid var(--border-color);
                border-radius: 12px;
                padding: 10px 16px;
                flex: 1;
                text-align: center;
            }
            .pax-pill .count {
                font-size: 18px;
                font-weight: 800;
                color: var(--primary);
                display: block;
            }
            .pax-pill .label {
                font-size: 9px;
                font-weight: 700;
                color: var(--text-muted);
                text-transform: uppercase;
            }

            .addon-box {
                border: 1px solid var(--border-color);
                border-radius: 16px;
                overflow: hidden;
            }
            .addon-line {
                display: flex;
                justify-content: space-between;
                padding: 10px 16px;
                background: #fff;
                border-bottom: 1px solid var(--border-color);
            }
            .addon-line:last-child { border-bottom: none; }
            .addon-name { font-weight: 600; font-size: 12px; }
            .addon-qty { font-weight: 800; color: var(--primary); }

            .notes-area {
                background: #fff9eb;
                border-radius: 16px;
                padding: 16px;
                color: #854d0e;
                font-size: 12px;
                font-weight: 600;
                border: 1px solid #fef3c7;
                line-height: 1.5;
            }

            .footer {
                margin-top: 40px;
                padding-top: 24px;
                border-top: 1px solid var(--border-color);
                display: flex;
                justify-content: space-between;
                font-size: 10px;
                color: var(--text-muted);
                font-weight: 600;
            }

            @media print {
              body { padding: 0; }
              .container {
                  margin: 0;
                  padding: 10px;
                  border: none;
                  max-width: 100%;
              }
              @page { margin: 1cm; }
            }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <div class="logo-container">
                ${logoUrl ? `<img src="${logoUrl}" class="logo-img" alt="${siteName}" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">` : ''}
                <span class="logo-placeholder" style="${logoUrl ? 'display:none;' : ''}">${siteName.toUpperCase()}</span>
              </div>
              <div style="text-align: right;">
                <div class="booking-badge">#${booking.id.toUpperCase()}</div>
                <div style="margin-top: 6px; font-size:11px; font-weight:700; color: var(--text-muted);">Booking Reference</div>
              </div>
            </div>

            <div class="manifest-title-area">
              <h1>Tour Manifest</h1>
              <p>Operational summary for on-ground field team</p>
            </div>

            <div class="main-grid">
              <div class="left-col">
                <div class="section">
                  <div class="section-label">General Information</div>
                  <div class="info-card">
                    <div class="data-row">
                      <div class="data-item full">
                        <span class="label">Tour / Activity Name</span>
                        <span class="value" style="font-size: 16px; color: var(--primary);">${booking.tourTitle}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Package Type</span>
                        <span class="value">${booking.packageName}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Trip Date</span>
                        <span class="value">${booking.date}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Meeting / Pickup</span>
                        <span class="value">${booking.time || booking.timeSlot || 'TBA'}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Status</span>
                        <span class="value" style="text-transform: uppercase;">${booking.status}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div class="section">
                  <div class="section-label">Participant Details</div>
                  <div class="info-card">
                    <div class="data-row">
                      <div class="data-item">
                        <span class="label">Guest Name</span>
                        <span class="value">${booking.customerData?.fullName || 'Guest'}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Nationality</span>
                        <span class="value">${booking.customerData?.nationality || 'N/A'}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Contact Number</span>
                        <span class="value">${booking.customerData?.phone || 'N/A'}</span>
                      </div>
                      <div class="data-item">
                        <span class="label">Email</span>
                        <span class="value">${booking.customerData?.email || 'N/A'}</span>
                      </div>
                    </div>
                    
                    <div class="pax-summary">
                      <div class="pax-pill">
                        <span class="count">${booking.participants.adults}</span>
                        <span class="label">Adults</span>
                      </div>
                      <div class="pax-pill">
                        <span class="count">${booking.participants.children}</span>
                        <span class="label">Children</span>
                      </div>
                      <div class="pax-pill" style="background: var(--primary-light); border-color: var(--primary);">
                        <span class="count">${booking.participants.adults + booking.participants.children}</span>
                        <span class="label" style="color: var(--primary);">Total Pax</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div class="section">
                    <div class="section-label">Pickup & Arrival Info</div>
                    <div class="info-card">
                        <div class="data-item full">
                            <span class="label">Location / Hotel Name</span>
                            <span class="value">${booking.customerData.pickupAddress || 'No Pickup Requested'}</span>
                        </div>
                    </div>
                </div>
              </div>

              <div class="right-col">
                ${booking.selectedAddOns?.length > 0 ? `
                <div class="section">
                  <div class="section-label">Booked Add-Ons</div>
                  <div class="addon-box">
                    ${booking.selectedAddOns.map(addon => `
                      <div class="addon-line">
                        <span class="addon-name">${addon.name}</span>
                        <span class="addon-qty">x${addon.quantity}</span>
                      </div>
                    `).join('')}
                  </div>
                </div>
                ` : ''}

                <div class="section">
                    <div class="section-label">Special Requirements</div>
                    <div class="notes-area">
                        ${booking.customerData.specialRequirements || 'No special requirements noted for this trip.'}
                    </div>
                </div>

                <div class="section">
                    <div class="section-label">Guide Assignment</div>
                    <div class="info-card" style="padding: 16px;">
                        <span class="label" style="font-size: 9px; margin-bottom: 2px;">Assigned Field Team</span>
                        <span class="value">${booking.assignedGuideName || 'Pending Assignment'}</span>
                        ${booking.assignedGuideWhatsapp ? `<span class="label" style="font-size: 8px; margin-top: 4px;">Contact: ${booking.assignedGuideWhatsapp}</span>` : ''}
                    </div>
                </div>
              </div>
            </div>

            <div class="footer">
              <span>Verified Operational Document • ${siteName}</span>
              <span>Generated: ${new Date().toLocaleString()}</span>
            </div>
          </div>
          <script>
            window.onload = function() {
              window.print();
              setTimeout(function() { window.close(); }, 1200);
            };
          </script>
        </body>
      </html>
    `;

    printWindow.document.write(manifestHtml);
    printWindow.document.close();
  };

  const updateBookingStatus = async (id: string, status: 'confirmed' | 'cancelled' | 'pending' | 'review_required' | 'completed' | 'no_show') => {
    const actorRole = effectiveRole || normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
    if (!['boss', 'manager', 'reservation'].includes(actorRole)) {
        alert("Action restricted: Only Superadmin, Manager, or Reservation staff can update booking status.");
        return;
    }
    
    setLoadingStates(prev => ({ ...prev, statusUpdating: true }));
    try {
      await updateDoc(doc(db, 'bookings', id), {
        status,
        ...(status === 'no_show' ? { noShowAt: new Date().toISOString() } : {}),
        updatedAt: serverTimestamp(),
      });
      logSystemEvent({
        category: 'booking',
        action: 'Booking Status Updated',
        entityType: 'bookings',
        entityId: id,
        summary: `Changed booking #${id.slice(-8).toUpperCase()} status to ${status}`,
        actorProfile: currentUserProfile,
      });
      
      // Send Email Notification
      const bookingSnap = await getDoc(doc(db, 'bookings', id));
      if (bookingSnap.exists()) {
         const bookingData = { id: bookingSnap.id, ...bookingSnap.data() } as Booking;
         
         const emailPromises: Promise<any>[] = [];

         if (status === 'confirmed') {
           // Automatically create mapped RFID Wristband (with Customer ID + Activities, Add-Ons, Extras) & sync revenue to Accounting
           issueRfidAndSyncBookingToLedger(bookingData).catch(err => console.warn("RFID & Accounting auto-sync warning:", err));
           // Customer: Booking Status Changed from Pending to Confirmed
           emailPromises.push(sendBookingEmail('booking_status_confirmed', bookingData));
           // Admin: Booking Confirmed by Admin
           emailPromises.push(sendBookingEmail('admin_booking_confirmed', bookingData));
           // Supplier: Booking Confirmed by Admin
           emailPromises.push(sendBookingEmail('supplier_booking_confirmed', bookingData));
         } else if (status === 'cancelled') {
           // Customer: Booking Canceled (Approved by admin)
           emailPromises.push(sendBookingEmail('booking_cancelled', bookingData));
           // Admin: Booking Canceled Approved
           emailPromises.push(sendBookingEmail('admin_booking_cancellation_approved', bookingData));
           // Supplier: Booking Canceled Approved
           emailPromises.push(sendBookingEmail('supplier_booking_cancellation_approved', bookingData));
         } else if (status === 'completed') {
           // Customer: Tour Completed, Thank you and Review Request
           emailPromises.push(sendBookingEmail('tour_completed_review_request', bookingData));
           // Admin: Booking Completed
           emailPromises.push(sendBookingEmail('admin_booking_completed', bookingData));
           // Supplier: Booking Completed
           emailPromises.push(sendBookingEmail('supplier_booking_completed', bookingData));
         } else if (status === 'review_required') {
           if (bookingData.cancellationRequested) {
             emailPromises.push(sendBookingEmail('booking_cancellation_request', bookingData));
             emailPromises.push(sendBookingEmail('admin_booking_cancellation_request', bookingData));
             emailPromises.push(sendBookingEmail('supplier_booking_cancellation_request', bookingData));
           } else {
             emailPromises.push(sendBookingEmail('booking_change_request', bookingData));
             emailPromises.push(sendBookingEmail('admin_booking_change_request', bookingData));
             emailPromises.push(sendBookingEmail('supplier_booking_change_request', bookingData));
           }
         } else {
           emailPromises.push(sendBookingEmail('booking_status_updated', bookingData));
         }

         await Promise.all(emailPromises).catch(err => console.error("Error sending role-based status emails:", err));
         
         // Trigger WhatsApp
         await sendWhatsAppNotification('booking_status_updated', bookingData);
      }

      alert(`Booking status changed to ${status} successfully and notifications sent!`);
    } catch (err) {
      console.error(err);
      alert("Failed to update status.");
    } finally {
      setLoadingStates(prev => ({ ...prev, statusUpdating: false }));
    }
  };

  const handleDeleteBooking = async (id: string) => {
    const targetBooking = bookings.find((b) => b.id === id);
    const isPreviewingOtherRole = Boolean(viewAsRole && viewAsRole !== realRole);
    const allowDirect = canDirectDelete(
      effectiveRole,
      isPreviewingOtherRole ? undefined : currentUserProfile?.email
    );
    if (!allowDirect) {
      setPendingDeleteTarget({
        targetCollection: 'bookings',
        targetId: id,
        targetLabel: `Booking #${id.slice(-8).toUpperCase()} — ${targetBooking?.customerData?.fullName || 'Guest'}`,
      });
      return;
    }
    if (confirm("Are you sure you want to PERMANENTLY delete this booking? This action cannot be undone.")) {
      setLoadingStates(prev => ({ ...prev, deletingBooking: true }));
      try {
        await deleteDoc(doc(db, 'bookings', id));
        logSystemEvent({
          category: 'booking',
          action: 'Booking Deleted',
          entityType: 'bookings',
          entityId: id,
          summary: `Permanently deleted booking #${id.slice(-8).toUpperCase()} (${targetBooking?.customerData?.fullName || 'Guest'})`,
          actorProfile: currentUserProfile,
          severity: 'warning',
        });
        setIsBookingDetailOpen(false);
        setGlobalSelectedBooking(null);
        alert("Booking deleted successfully!");
      } catch (err) {
        console.error(err);
        alert("Failed to delete booking.");
      } finally {
        setLoadingStates(prev => ({ ...prev, deletingBooking: false }));
      }
    }
  };

  const handleAddInternalNote = async () => {
    if (!newNote.trim() || !globalSelectedBooking) return;
    
    setLoadingStates(prev => ({ ...prev, addingNote: true }));
    const newLog: BookingLog = {
      timestamp: new Date().toISOString(),
      message: newNote,
      type: 'note',
      userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin'
    };
    
    const updatedLogs = [...(globalSelectedBooking.logs || []), newLog];
    const updatedBooking = { ...globalSelectedBooking, logs: updatedLogs };
    
    setGlobalSelectedBooking(updatedBooking);
    setNewNote('');
    
    try {
      await updateDoc(doc(db, 'bookings', globalSelectedBooking.id), {
        logs: updatedLogs,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      console.error("Failed to save note:", err);
    } finally {
      setLoadingStates(prev => ({ ...prev, addingNote: false }));
    }
  };

  const handleSaveBookingChange = async (e: FormEvent) => {
    e.preventDefault();
    const actorRole = normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
    if (!['boss', 'manager', 'reservation', 'accounting'].includes(actorRole)) {
        alert("Action restricted: Only Boss, Manager, Reservation, or Accounting staff can modify bookings.");
        return;
    }
    if (!globalSelectedBooking) return;
    setLoadingStates(prev => ({ ...prev, updatingBooking: true }));
    try {
      const { id, ...data } = globalSelectedBooking;
      
      // Handle Auto-logging of changes
      const newLogs: BookingLog[] = [...(globalSelectedBooking.logs || [])];
      const adminName = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin';
      
      if (originalBooking) {
        if (globalSelectedBooking.status !== originalBooking.status) {
          newLogs.push({
            timestamp: new Date().toISOString(),
            message: `Status changed from ${originalBooking.status} to ${globalSelectedBooking.status}`,
            type: 'status_change',
            userName: adminName
          });
        }
        if (globalSelectedBooking.date !== originalBooking.date) {
            newLogs.push({
              timestamp: new Date().toISOString(),
              message: `Tour date changed from ${originalBooking.date} to ${globalSelectedBooking.date}`,
              type: 'system',
              userName: adminName
            });
        }
        if (globalSelectedBooking.paymentStatus !== originalBooking.paymentStatus) {
            newLogs.push({
              timestamp: new Date().toISOString(),
              message: `Payment status changed from ${originalBooking.paymentStatus} to ${globalSelectedBooking.paymentStatus}`,
              type: 'system',
              userName: adminName
            });
        }
        if (globalSelectedBooking.packageName !== originalBooking.packageName) {
            newLogs.push({
              timestamp: new Date().toISOString(),
              message: `Package changed from ${originalBooking.packageName} to ${globalSelectedBooking.packageName}`,
              type: 'system',
              userName: adminName
            });
        }
        if (globalSelectedBooking.participants.adults !== originalBooking.participants.adults || globalSelectedBooking.participants.children !== originalBooking.participants.children) {
            newLogs.push({
              timestamp: new Date().toISOString(),
              message: `Participants updated: ${globalSelectedBooking.participants.adults}A, ${globalSelectedBooking.participants.children}C`,
              type: 'system',
              userName: adminName
            });
        }
      }

      const wasAgentReferred = Boolean(
        originalBooking &&
          !originalBooking.isWalkIn &&
          (originalBooking.agentId ||
            (originalBooking.agentName && !/^ota\s*-/i.test(originalBooking.agentName)))
      );

      const finalData = {
        ...data,
        ...(wasAgentReferred && originalBooking
          ? {
              isWalkIn: false,
              agentId: originalBooking.agentId || '',
              agentName: originalBooking.agentName || '',
              agentAgencyName: originalBooking.agentAgencyName || '',
              agentReferralLocked: true,
            }
          : {}),
        logs: newLogs,
      };
      await updateDoc(doc(db, 'bookings', id), finalData as any);

      // Auto-generate / sync AR invoice if booking uses Invoice payment method or transitions to Invoiced/Paid
      const updatedBookingWithLogs = { ...globalSelectedBooking, logs: newLogs } as Booking;
      try {
        if (
          isInvoicePaymentMethod(updatedBookingWithLogs.paymentMethod) ||
          updatedBookingWithLogs.paymentStatus === 'invoiced' ||
          Boolean(updatedBookingWithLogs.invoiceId)
        ) {
          await ensureBookingInvoice(updatedBookingWithLogs, {
            postArJournal:
              updatedBookingWithLogs.paymentStatus === 'invoiced' ||
              updatedBookingWithLogs.paymentStatus === 'partially_paid',
            markSent:
              updatedBookingWithLogs.paymentStatus === 'invoiced' &&
              originalBooking?.paymentStatus !== 'invoiced',
          });
        }
      } catch (invErr) {
        console.warn('Invoice sync skipped:', invErr);
      }

      // Determine logical change for specific email branding and send to stakeholders
      const emailPromises: Promise<any>[] = [];
      
      if (originalBooking) {
        const statusChanged = globalSelectedBooking.status !== originalBooking.status;
        const dateChanged = globalSelectedBooking.date !== originalBooking.date;
        const participantsChanged = 
          globalSelectedBooking.participants.adults !== originalBooking.participants.adults ||
          globalSelectedBooking.participants.children !== originalBooking.participants.children;
        const addOnsChanged = JSON.stringify(globalSelectedBooking.selectedAddOns || []) !== JSON.stringify(originalBooking.selectedAddOns || []);
        
        const isApproved = statusChanged && 
          originalBooking.status === 'review_required' && 
          globalSelectedBooking.status === 'confirmed';

        if (isApproved) {
          // Booking Change Approved
          emailPromises.push(sendBookingEmail('booking_change_approved', updatedBookingWithLogs));
          emailPromises.push(sendBookingEmail('admin_booking_change_approved', updatedBookingWithLogs));
          emailPromises.push(sendBookingEmail('supplier_booking_change_approved', updatedBookingWithLogs));
        } else if (statusChanged) {
          if (globalSelectedBooking.status === 'confirmed') {
            emailPromises.push(sendBookingEmail('booking_status_confirmed', updatedBookingWithLogs));
            emailPromises.push(sendBookingEmail('admin_booking_confirmed', updatedBookingWithLogs));
            emailPromises.push(sendBookingEmail('supplier_booking_confirmed', updatedBookingWithLogs));
          } else if (globalSelectedBooking.status === 'cancelled') {
            emailPromises.push(sendBookingEmail('booking_cancelled', updatedBookingWithLogs));
            emailPromises.push(sendBookingEmail('admin_booking_cancellation_approved', updatedBookingWithLogs));
            emailPromises.push(sendBookingEmail('supplier_booking_cancellation_approved', updatedBookingWithLogs));
          } else if (globalSelectedBooking.status === 'completed') {
            emailPromises.push(sendBookingEmail('tour_completed_review_request', updatedBookingWithLogs));
            emailPromises.push(sendBookingEmail('admin_booking_completed', updatedBookingWithLogs));
            emailPromises.push(sendBookingEmail('supplier_booking_completed', updatedBookingWithLogs));
          } else {
            emailPromises.push(sendBookingEmail('booking_status_updated', updatedBookingWithLogs));
          }
        } else if (dateChanged || participantsChanged || addOnsChanged) {
          // Booking Changed by admin
          emailPromises.push(sendBookingEmail('booking_updated_by_admin', updatedBookingWithLogs));
          emailPromises.push(sendBookingEmail('admin_booking_change_approved', updatedBookingWithLogs));
          emailPromises.push(sendBookingEmail('supplier_booking_change_approved', updatedBookingWithLogs));
        } else if (globalSelectedBooking.paymentStatus !== originalBooking.paymentStatus && globalSelectedBooking.paymentStatus === 'paid') {
          emailPromises.push(sendBookingEmail('booking_payment_received', updatedBookingWithLogs));
        } else {
          // Default fallback
          emailPromises.push(sendBookingEmail('booking_status_updated', updatedBookingWithLogs));
        }
      } else {
        emailPromises.push(sendBookingEmail('booking_status_updated', updatedBookingWithLogs));
      }
      
      // Trigger notifications in the background to ensure instant and ultra-resilient save operations
      Promise.all([
        ...emailPromises,
        sendWhatsAppNotification('booking_status_updated', updatedBookingWithLogs).catch(err => console.error("Error sending WhatsApp save notification:", err))
      ]).catch(err => {
        console.error("Error processing booking save notifications:", err);
      });
      
      alert("Booking updated successfully and notifications sent!");
      setIsEditingTrip(false);
      setBookingDetailFocusField(null);
      setIsBookingDetailOpen(false);

      setOriginalBooking(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `bookings/${globalSelectedBooking?.id}`);
      console.error(err);
      alert("Failed to save booking. " + (err instanceof Error ? err.message : 'Unknown error'));
    } finally {
      setLoadingStates(prev => ({ ...prev, updatingBooking: false }));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      // Hydrate selected add-ons from global list for frontend snapshots
      const selectedAddOnObjects = globalAddOns.filter(a => formData.addOnIds?.includes(a.id));
      const selectedTransportObjects = globalTransports.filter(t => formData.transportIds?.includes(t.id));

      const isSupplier = currentUserProfile?.role === 'supplier';
      const dataToSave = {
        ...formData,
        ...(isSupplier && {
          supplierId: currentUserProfile.uid,
          supplierName: currentUserProfile.companyName || currentUserProfile.displayName,
          status: editingId ? (formData.status || 'draft') : 'draft'
        }),
        addOns: selectedAddOnObjects, // Full objects for frontend
        transports: selectedTransportObjects, // Full objects for frontend
        highlights: highlightsText.split('\n').filter(line => line.trim() !== ''),
        inclusions: inclusionsText.split('\n').filter(line => line.trim() !== ''),
        redeemableItems: Array.isArray(formData.redeemableItems)
          ? formData.redeemableItems
              .filter(r => r && r.label && r.label.trim() !== '')
              .map((r, idx) => ({ ...r, label: r.label.trim(), order: idx + 1 }))
          : [],
        exclusions: exclusionsText.split('\n').filter(line => line.trim() !== ''),
        languages: languagesText.split('\n').filter(line => line.trim() !== ''),
        packages: (formData.packages || []).map(pkg => ({
          ...pkg,
          inclusions: (pkg.inclusions || []).filter(l => l.trim() !== ''),
          redeemableItems: Array.isArray(pkg.redeemableItems)
            ? pkg.redeemableItems
                .filter(r => r && r.label && r.label.trim() !== '')
                .map((r, idx) => ({ ...r, label: r.label.trim(), order: idx + 1 }))
            : [],
          exclusions: (pkg.exclusions || []).filter(l => l.trim() !== '')
        })),
        infoSections: (formData.infoSections || []).map(section => ({
          ...section,
          content: Array.isArray(section.content) ? section.content.filter(l => l.trim() !== '') : []
        })),
        updatedAt: serverTimestamp()
      };

      if (editingId) {
        await updateDoc(doc(db, 'tours', editingId), dataToSave);
        logSystemEvent({
          category: 'catalog',
          action: 'Tour Updated',
          entityType: 'tours',
          entityId: editingId,
          summary: `Updated tour package "${formData.title}"`,
          actorProfile: currentUserProfile,
        });
      } else {
        const created = await addDoc(collection(db, 'tours'), {
          ...dataToSave,
          createdAt: serverTimestamp(),
        });
        logSystemEvent({
          category: 'catalog',
          action: 'Tour Created',
          entityType: 'tours',
          entityId: created.id,
          summary: `Created tour package "${formData.title}"`,
          actorProfile: currentUserProfile,
        });
        resetForm();
      }
      alert("Success!");
    } catch (error) {
      console.error("Error saving tour", error);
      alert("Error saving tour. Check permissions.");
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setExpandedPackages([]);
    setExpandedItinerary([]);
    setActiveTab('basic');
    setHighlightsText('');
    setInclusionsText('');
    setExclusionsText('');
    setLanguagesText('');
    setFormData({
      title: '', slug: '', description: '', categoryId: '', tourTypeId: '', locationId: '',
      location: '', duration: '',
      regularPrice: 0, discountPrice: 0, cogsIDR: 0, gallery: [], featuredImage: '',
      highlights: [], inclusions: [], redeemableItems: [], exclusions: [], itinerary: [],
      languages: [], packages: [], addOnIds: [], transportIds: [], meetingPoint: '', labelIds: [], 
      imageLabelId: '', belowTitleLabelId: '', priceLabelId: '',
      faqs: [], locationMapUrl: '',
      infoSections: [], importantInfo: '',
      maxCapacity: 0, slotCapacity: 0,
      supplierId: '', supplierName: '', status: 'draft'
    });
  };

  const handleEdit = (tour: Tour) => {
    setEditingId(tour.id);
    setExpandedPackages([]);
    setExpandedItinerary([]);
    setHighlightsText(tour.highlights?.join('\n') || '');
    setInclusionsText(tour.inclusions?.join('\n') || '');
    setExclusionsText(tour.exclusions?.join('\n') || '');
    setLanguagesText(tour.languages?.join('\n') || '');
    setFormData({
      ...formData, // default values
      ...tour,
      gallery: tour.gallery || [],
      highlights: tour.highlights || [],
      inclusions: tour.inclusions || [],
      redeemableItems:
        Array.isArray(tour.redeemableItems) && tour.redeemableItems.length > 0
          ? tour.redeemableItems
          : buildDefaultRedeemableFromPlain(tour.inclusions),
      exclusions: tour.exclusions || [],
      itinerary: tour.itinerary || [],
      packages: (tour.packages || []).map((pkg) => ({
        ...pkg,
        redeemableItems:
          Array.isArray(pkg.redeemableItems) && pkg.redeemableItems.length > 0
            ? pkg.redeemableItems
            : buildDefaultRedeemableFromPlain(pkg.inclusions),
      })),
      addOns: tour.addOns || [],
      faqs: tour.faqs || [],
      languages: tour.languages || [],
      labelIds: tour.labelIds || [],
      infoSections: tour.infoSections || []
    });
    setActiveTab('basic');
    setActiveMenu('tours');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCloneTour = async (tour: Tour) => {
    if (!confirm(`Clone "${tour.title}"?`)) return;
    try {
      const { id, createdAt, updatedAt, ...clonedData } = tour;
      const newTitle = `${clonedData.title} (Copy)`;
      const newSlug = `${clonedData.slug}-copy-${Math.floor(Math.random() * 1000)}`;
      
      await addDoc(collection(db, 'tours'), {
        ...clonedData,
        title: newTitle,
        slug: newSlug,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      alert("Tour cloned successfully!");
    } catch (error) {
      console.error("Error cloning tour", error);
      alert("Failed to clone tour.");
    }
  };

  const handleDelete = async (id: string) => {
    const tourObj = tours.find((t) => t.id === id);
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
      setPendingDeleteTarget({
        targetCollection: 'tours',
        targetId: id,
        targetLabel: `Tour: ${tourObj?.title || id}`,
      });
      return;
    }
    if (confirm("Are you sure you want to delete this tour?")) {
      await deleteDoc(doc(db, 'tours', id));
      logSystemEvent({
        category: 'catalog',
        action: 'Tour Deleted',
        entityType: 'tours',
        entityId: id,
        summary: `Deleted tour package "${tourObj?.title || id}"`,
        actorProfile: currentUserProfile,
        severity: 'warning',
      });
    }
  };

  // Helper for adding/removing items in arrays
  const addArrayItem = (field: keyof Tour, defaultValue: any) => {
    const current = Array.isArray(formData[field]) ? (formData[field] as any[]) : [];
    const newList = [...current, defaultValue];
    setFormData({ ...formData, [field]: newList });
    
    // Automatically expand the new item
    if (field === 'packages') {
      setExpandedPackages(prev => [...prev, current.length]);
    } else if (field === 'itinerary') {
      setExpandedItinerary(prev => [...prev, current.length]);
    }
  };

  const updateArrayItem = (field: keyof Tour, index: number, value: any) => {
    const current = Array.isArray(formData[field]) ? [...(formData[field] as any[])] : [];
    current[index] = value;
    setFormData({ ...formData, [field]: current });
  };

  const removeArrayItem = (field: keyof Tour, index: number) => {
    const current = Array.isArray(formData[field]) ? [...(formData[field] as any[])] : [];
    current.splice(index, 1);
    setFormData({ ...formData, [field]: current });

    // Update expanded states
    if (field === 'packages') {
      setExpandedPackages(prev => prev.filter(i => i !== index).map(i => i > index ? i - 1 : i));
    } else if (field === 'itinerary') {
      setExpandedItinerary(prev => prev.filter(i => i !== index).map(i => i > index ? i - 1 : i));
    }
  };

  const handleItineraryImageUpload = async (index: number, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      const url = await uploadImage(file);
      const newItinerary = [...(formData.itinerary || [])];
      newItinerary[index] = { ...newItinerary[index], image: url };
      setFormData({ ...formData, itinerary: newItinerary });
    } catch (error) {
      alert("Image upload failed");
    } finally {
      setIsUploading(false);
    }
  };

  // File Upload to Firebase (Multi-file Support)
  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsUploading(true);
    try {
      const uploadPromises = Array.from(files).map(file => uploadImage(file as File));
      const urls = await Promise.all(uploadPromises);
      const currentGallery = formData.gallery || [];
      const updatedGallery = [...currentGallery, ...urls];
      setFormData({
        ...formData,
        featuredImage: formData.featuredImage || updatedGallery[0] || '',
        gallery: updatedGallery
      });
    } catch (error: any) {
      alert(error?.message || "Image upload failed. Please try again.");
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  const tabs: { id: Tab; label: string; icon: any }[] = [
    { id: 'basic', label: 'Basic Info', icon: Layout },
    { id: 'content', label: 'Highlights', icon: ImageIcon },
    { id: 'inclusions', label: 'Incl/Excl', icon: CheckCircle },
    { id: 'pricing', label: 'Pricing & Pkgs', icon: DollarSign },
    { id: 'itinerary', label: 'Itinerary', icon: MapIcon },
    { id: 'addOns', label: 'Add-ons', icon: PlusCircle },
    { id: 'transports', label: 'Transports', icon: Car },
    { id: 'info', label: 'Important Info', icon: ShieldAlert },
    { id: 'faq', label: 'Policies & FAQ', icon: Info },
    { id: 'seo', label: 'SEO Settings', icon: Globe },
  ];

  // Dummy data seeder removed — all collections use live Firestore data.

  const ScheduleCalendar = () => {
    const [viewDate, setViewDate] = useState(new Date());
    const [selectedDate, setSelectedDate] = useState(new Date());
    // Data is managed by parent Admin component
    const loading = false;

    const monthStart = startOfMonth(viewDate);
    const monthEnd = endOfMonth(monthStart);
    const startDate = startOfWeek(monthStart);
    const endDate = endOfWeek(monthEnd);

    const calendarDays = eachDayOfInterval({
      start: startDate,
      end: endDate,
    });

    const getBookingsForDay = (day: Date) => {
      return bookings.filter(b => {
        try {
          const bookingDate = parseISO(b.date);
          return isSameDay(bookingDate, day);
        } catch (e) {
          return false;
        }
      });
    };

    const nextMonth = () => setViewDate(addMonths(viewDate, 1));
    const previousMonth = () => setViewDate(subMonths(viewDate, 1));
    const goToToday = () => {
      setViewDate(new Date());
      setSelectedDate(new Date());
    };

    const selectedDayBookings = getBookingsForDay(selectedDate);
    const totalGuests = selectedDayBookings.reduce((sum, b) => sum + (b.participants.adults + b.participants.children), 0);
    const totalRevenue = selectedDayBookings.reduce((sum, b) => sum + b.totalAmount, 0);

    if (loading) return <div className="flex justify-center p-20"><Icons.Loader2 className="animate-spin text-primary" /></div>;

    return (
      <div className="space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Tour Schedule Calendar</h2>
            <p className="text-gray-500 font-medium text-sm">View and manage your tour bookings by date</p>
          </div>
          <button 
            onClick={() => setActiveMenu('bookings')}
            className="px-6 py-3 rounded-xl border-2 border-gray-100 font-black text-xs uppercase tracking-widest hover:bg-gray-50 transition-all flex items-center gap-2"
          >
            <Icons.List className="h-4 w-4" /> View All Bookings
          </button>
        </div>

        <div className="bg-white rounded-[10px] border border-gray-100 shadow-sm overflow-hidden p-8">
          <div className="flex items-center justify-between mb-10">
            <div className="flex items-center gap-8">
               <div className="flex items-center gap-2">
                 <button onClick={previousMonth} className="p-2 hover:bg-gray-50 rounded-lg text-gray-400 group transition-all">
                    <Icons.ChevronLeft className="h-5 w-5 group-hover:text-gray-900" />
                 </button>
                 <h3 className="text-xl font-black text-gray-900 min-w-[160px] text-center">
                    {format(viewDate, 'MMMM yyyy')}
                 </h3>
                 <button onClick={nextMonth} className="p-2 hover:bg-gray-50 rounded-lg text-gray-400 group transition-all">
                    <Icons.ChevronRight className="h-5 w-5 group-hover:text-gray-900" />
                 </button>
               </div>
            </div>
            <button 
              onClick={goToToday}
              className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold text-xs transition-colors flex items-center gap-2 cursor-pointer"
            >
              <Icons.Calendar className="h-4 w-4" /> Today
            </button>
          </div>

          <div className="grid grid-cols-7 gap-px rounded-xl overflow-hidden bg-gray-100 border border-gray-100">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
              <div key={day} className="bg-gray-50 py-4 text-center">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">{day}</span>
              </div>
            ))}
            
            {calendarDays.map((day, idx) => {
              const dayBookings = getBookingsForDay(day);
              const isSelected = isSameDay(day, selectedDate);
              const isCurrentMonth = isSameMonth(day, monthStart);
              const guestsCount = dayBookings.reduce((sum, b) => sum + (b.participants.adults + b.participants.children), 0);

              return (
                <div 
                  key={idx}
                  onClick={() => setSelectedDate(day)}
                  className={cn(
                    "min-h-[140px] bg-white p-4 transition-all cursor-pointer relative",
                    !isCurrentMonth && "bg-gray-50/30",
                    isSelected && "ring-2 ring-primary ring-inset z-10 bg-orange-50/30"
                  )}
                >
                  <div className="flex justify-between items-start mb-2">
                    <span className={cn(
                      "text-sm font-black transition-colors",
                      !isCurrentMonth ? "text-gray-300" : isToday(day) ? "text-primary" : "text-gray-500",
                      isSelected && "text-primary"
                    )}>
                      {format(day, 'd')}
                    </span>
                    {dayBookings.length > 0 && (
                      <div className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        dayBookings.some(b => b.status === 'confirmed') ? "bg-orange-500" : "bg-red-500"
                      )} />
                    )}
                  </div>

                  {dayBookings.length > 0 && isCurrentMonth && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-black text-gray-900 leading-tight">
                        {dayBookings.length} booking{dayBookings.length > 1 ? 's' : ''}
                      </div>
                      <div className="flex items-center gap-1 text-[10px] font-bold text-gray-400">
                         <Icons.Users className="h-2.5 w-2.5" />
                         {guestsCount} people
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Selected Day Details */}
        <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
           <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h3 className="text-2xl font-black text-gray-900 tracking-tight">
                  {format(selectedDate, 'EEEE, MMMM d, yyyy')}
                </h3>
                <p className="text-gray-500 font-bold text-sm">
                  {selectedDayBookings.length} booking{selectedDayBookings.length !== 1 ? 's' : ''} scheduled
                </p>
              </div>
              <div className="flex items-center gap-8 bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
                 <div className="text-right">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Total Guests</p>
                    <p className="text-2xl font-black text-gray-900">{totalGuests}</p>
                 </div>
                 <div className="w-px h-10 bg-gray-100" />
                 <div className="text-right">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Total Revenue</p>
                    <p className="text-2xl font-black text-primary font-mono">{formatPrice(totalRevenue)}</p>
                 </div>
              </div>
           </div>

           <div className="grid gap-4">
              {selectedDayBookings.map(booking => (
                <div key={booking.id} className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm hover:border-primary/50 transition-all group flex flex-col md:flex-row md:items-center justify-between gap-6">
                   <div className="flex items-start gap-4">
                      <div className="h-12 w-12 rounded-xl bg-gray-50 flex items-center justify-center text-gray-400 group-hover:text-primary transition-colors shrink-0">
                         <Icons.MapPin className="h-6 w-6" />
                      </div>
                      <div className="space-y-1">
                         <div className="flex items-center gap-3">
                           <h4 className="font-black text-gray-900 text-lg">{booking.tourTitle}</h4>
                           <div className="flex gap-2">
                             <span className={cn(
                               "px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest",
                               booking.status === 'confirmed' ? "bg-orange-100 text-orange-700" :
                               booking.status === 'cancelled' ? "bg-red-100 text-red-700" : "bg-red-50 text-red-700 border border-red-200"
                             )}>
                               {booking.status}
                             </span>
                             {booking.bookingSource && (
                               <span className="px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest bg-gray-100 text-gray-600 border border-gray-200">
                                 {booking.bookingSource}
                               </span>
                             )}
                           </div>
                         </div>
                         <div className="grid grid-cols-2 gap-x-8 gap-y-1">
                            <div className="flex items-center gap-2">
                               <span className="text-[10px] font-bold text-gray-400">Guest:</span>
                               <span className="text-xs font-black text-gray-700">{booking.customerData?.fullName || 'Guest'}</span>
                            </div>
                            <div className="flex items-center gap-2">
                               <span className="text-[10px] font-bold text-gray-400">Email:</span>
                               <span className="text-xs font-bold text-gray-700">{booking.customerData?.email || 'N/A'}</span>
                            </div>
                            <div className="flex items-center gap-2">
                               <span className="text-[10px] font-bold text-gray-400">Guests:</span>
                               <span className="text-xs font-black text-gray-700">{(booking.participants?.adults || 0) + (booking.participants?.children || 0)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                               <span className="text-[10px] font-bold text-gray-400">Total:</span>
                               <span className="text-xs font-black text-primary font-mono">{formatPrice(booking.totalAmount)}</span>
                            </div>
                            <div className="flex items-center gap-2">
                               <span className="text-[10px] font-bold text-gray-400">Guide:</span>
                               <span className="text-xs font-black text-primary uppercase tracking-tight">{booking.assignedGuideName || 'Not Assigned'}</span>
                            </div>
                         </div>
                      </div>
                   </div>
                   <button 
                     onClick={() => {
                        setGlobalSelectedBooking(booking);
                        setOriginalBooking(booking);
                        setIsBookingDetailOpen(true);
                     }}
                     className="px-6 py-3 rounded-xl border-2 border-gray-50 text-gray-900 font-black text-xs uppercase tracking-widest hover:border-primary hover:text-primary transition-all self-end md:self-center"
                   >
                     View Details
                   </button>
                </div>
              ))}               {selectedDayBookings.length === 0 && (
                <div className="p-12 text-center bg-gray-50/50 rounded-[10px] border border-gray-100 border-dashed">
                  <p className="text-gray-400 font-bold text-sm uppercase tracking-widest">No tours scheduled for this day</p>
                </div>
              )}
           </div>
        </div>
      </div>
    );
  };

  const BlogManager = () => {
    const [posts, setPosts] = useState<BlogPost[]>([]);
    const [loading, setLoading] = useState(true);
    const [editingPost, setEditingPost] = useState<Partial<BlogPost> | null>(null);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isGenerating, setIsGenerating] = useState(false);
    const [aiPrompt, setAiPrompt] = useState('');
    const [isAiModalOpen, setIsAiModalOpen] = useState(false);

    const handleGenerateBlog = async () => {
      if (!aiPrompt.trim()) return;
      setIsGenerating(true);
      try {
        const genData = await generateBlogPostData(aiPrompt, commSettings?.geminiApiKey);
        setEditingPost({
          ...editingPost,
          title: genData.title,
          excerpt: genData.excerpt,
          content: genData.content,
          category: genData.category,
          tags: genData.tags,
          slug: genData.title
            .toLowerCase()
            .replace(/[^\w\s-]/g, '')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
        });
        setIsAiModalOpen(false);
        setAiPrompt('');
        alert("Success! AI has generated the blog post content.");
      } catch (err: any) {
        alert(err.message || "Failed to generate blog post.");
      } finally {
        setIsGenerating(false);
      }
    };

    useEffect(() => {
      const q = query(collection(db, 'posts'), orderBy('createdAt', 'desc'));
      const unsubscribe = onSnapshot(q, (snapshot) => {
        setPosts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as BlogPost)));
        setLoading(false);
      }, (error) => {
        console.error("Posts fetch error:", error);
        setLoading(false);
      });
      return unsubscribe;
    }, []);

    const handleSavePost = async (e: FormEvent) => {
      e.preventDefault();
      if (!editingPost?.title || !editingPost?.slug) return;

      const postData = {
        ...editingPost,
        seo: editingPost.seo || { title: '', description: '' },
        updatedAt: serverTimestamp(),
      };

      if (!postData.createdAt) {
        postData.createdAt = serverTimestamp();
      }

      try {
        if (editingPost.id) {
          await updateDoc(doc(db, 'posts', editingPost.id), postData);
        } else {
          await addDoc(collection(db, 'posts'), postData);
        }
        setIsModalOpen(false);
        setEditingPost(null);
      } catch (err) {
        console.error("Error saving post:", err);
      }
    };

    const handleDeletePost = async (id: string) => {
      const postObj = posts.find((p) => p.id === id);
      if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
        setPendingDeleteTarget({
          targetCollection: 'posts',
          targetId: id,
          targetLabel: `Blog Article: ${postObj?.title || id}`,
        });
        return;
      }
      if (confirm("Delete this post?")) {
        await deleteDoc(doc(db, 'posts', id));
        logSystemEvent({
          category: 'content',
          action: 'Blog Post Deleted',
          entityType: 'posts',
          entityId: id,
          summary: `Deleted blog post "${postObj?.title || id}"`,
          actorProfile: currentUserProfile,
          severity: 'warning',
        });
      }
    };

    if (loading) return <div className="flex justify-center p-20"><Icons.Loader2 className="animate-spin text-primary" /></div>;

    return (
      <div className="space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Blog Articles</h2>
            <p className="text-gray-500 font-medium text-sm">Create and manage your stories and news.</p>
          </div>
          <button 
            onClick={() => { setEditingPost({ status: 'draft', tags: [] }); setIsModalOpen(true); }}
            className="bg-primary text-white px-6 py-3 rounded-xl font-black text-xs uppercase tracking-widest flex items-center gap-2"
          >
            <Icons.Plus className="h-4 w-4" /> New Article
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {posts.map(post => (
            <div key={post.id} className="bg-white rounded-[10px] border border-gray-100 shadow-sm overflow-hidden group">
              <div className="aspect-video relative overflow-hidden">
                <img 
                  src={post.featuredImage || 'https://picsum.photos/seed/blog/800/600'} 
                  className="w-full h-full object-cover transition-transform group-hover:scale-105" 
                  referrerPolicy="no-referrer"
                />
                <div className="absolute top-4 right-4 flex gap-2">
                  <button onClick={() => { setEditingPost(post); setIsModalOpen(true); }} className="p-2 bg-white/90 backdrop-blur rounded-lg text-blue-600 shadow-lg">
                    <Icons.Edit2 className="h-4 w-4" />
                  </button>
                  <button onClick={() => handleDeletePost(post.id)} className="p-2 bg-white/90 backdrop-blur rounded-lg text-red-600 shadow-lg">
                    <Icons.Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <div className="absolute bottom-4 left-4">
                  <span className={cn(
                    "px-2 py-1 rounded text-[10px] font-black uppercase tracking-widest",
                    post.status === 'published' ? "bg-orange-500 text-white" : "bg-amber-500 text-white"
                  )}>
                    {post.status}
                  </span>
                </div>
              </div>
              <div className="p-6">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-[10px] font-black text-primary uppercase tracking-widest">{post.category}</span>
                </div>
                <h3 className="font-black text-gray-900 line-clamp-1 mb-2">{post.title}</h3>
                <p className="text-xs text-gray-500 line-clamp-2">{post.excerpt}</p>
              </div>
            </div>
          ))}
        </div>

        <AnimatePresence>
          {isModalOpen && (
            <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsModalOpen(false)}
                className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
              />
              <motion.div 
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto bg-white rounded-3xl shadow-2xl p-8 space-y-6 scrollbar-hide"
              >
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-4">
                      <h3 className="text-xl font-black text-gray-900">{editingPost?.id ? 'Edit Article' : 'New Article'}</h3>
                      {!editingPost?.id && (
                        <button
                          type="button"
                          onClick={() => setIsAiModalOpen(true)}
                          className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-primary/5 text-primary text-[10px] font-black uppercase tracking-widest hover:bg-primary/10 transition-all border border-primary/20"
                        >
                          <Sparkles className="h-3 w-3" /> AI Write
                        </button>
                      )}
                    </div>
                    <button onClick={() => setIsModalOpen(false)} className="text-gray-400 hover:text-gray-900">
                      <Icons.X className="h-6 w-6" />
                    </button>
                  </div>

                <form onSubmit={handleSavePost} className="space-y-6">
                  <div className="grid md:grid-cols-2 gap-6">
                    <div className="space-y-2">
                      <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Title</label>
                      <input 
                        required
                        value={editingPost?.title || ''}
                        onChange={e => setEditingPost({ 
                          ...editingPost, 
                          title: e.target.value, 
                          slug: e.target.value
                            .toLowerCase()
                            .replace(/[^\w\s-]/g, '')
                            .replace(/\s+/g, '-')
                            .replace(/-+/g, '-') 
                        })}
                        placeholder="Article Title"
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Slug</label>
                      <input 
                        required
                        value={editingPost?.slug || ''}
                        onChange={e => setEditingPost({ ...editingPost, slug: e.target.value })}
                        placeholder="url-slug"
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all"
                      />
                    </div>
                  </div>

                  <div className="grid md:grid-cols-3 gap-6">
                    <div className="space-y-2">
                      <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Category</label>
                      <input 
                        value={editingPost?.category || ''}
                        onChange={e => setEditingPost({ ...editingPost, category: e.target.value })}
                        placeholder="e.g. Travel Tips"
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Author</label>
                      <input 
                        value={editingPost?.author || ''}
                        onChange={e => setEditingPost({ ...editingPost, author: e.target.value })}
                        placeholder="Author Name"
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Status</label>
                      <select 
                        value={editingPost?.status || 'draft'}
                        onChange={e => setEditingPost({ ...editingPost, status: e.target.value as any, publishedAt: e.target.value === 'published' ? (editingPost?.publishedAt || serverTimestamp()) : null })}
                        className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all appearance-none"
                      >
                        <option value="draft">Draft</option>
                        <option value="published">Published</option>
                      </select>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Featured Image</label>
                    <div className="flex gap-4 items-center">
                      <div className="h-24 w-40 bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl overflow-hidden relative group">
                        <img 
                          src={editingPost?.featuredImage || 'https://picsum.photos/seed/placeholder/800/600'} 
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-all flex items-center justify-center">
                          <Icons.Upload className="h-6 w-6 text-white" />
                          <input 
                            type="file"
                            accept="image/*"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                try {
                                  const url = await uploadImage(file);
                                  setEditingPost({ ...editingPost, featuredImage: url });
                                } catch (err) {
                                  alert("Upload failed.");
                                }
                              }
                            }}
                            className="absolute inset-0 opacity-0 cursor-pointer"
                          />
                        </div>
                      </div>
                      <div className="flex-1 space-y-4">
                        <div className="flex items-center justify-between">
                          <p className="text-[10px] font-bold text-gray-400">Paste Image URL, Upload, or Pick from Gallery</p>
                          <button
                            type="button"
                            onClick={() => {
                              openMediaGallery((urls) => {
                                if (urls[0]) {
                                  setEditingPost({ ...editingPost, featuredImage: urls[0] });
                                }
                              }, false);
                            }}
                            className="bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-black px-2.5 py-1 rounded-md border border-blue-100 flex items-center gap-1 transition-all"
                          >
                            <ImageIcon className="h-3 w-3" />
                            Pick from Gallery
                          </button>
                        </div>
                        <input 
                          value={editingPost?.featuredImage || ''}
                          onChange={e => setEditingPost({ ...editingPost, featuredImage: e.target.value })}
                          placeholder="https://..."
                          className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Tags (Comma separated)</label>
                    <input 
                      value={editingPost?.tags?.join(', ') || ''}
                      onChange={e => setEditingPost({ ...editingPost, tags: e.target.value.split(',').map(t => t.trim()).filter(Boolean) })}
                      placeholder="e.g. Travel, Bali, Adventure"
                      className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-bold text-sm focus:border-primary focus:bg-white outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Short Excerpt</label>
                    <textarea 
                      rows={2}
                      value={editingPost?.excerpt || ''}
                      onChange={e => setEditingPost({ ...editingPost, excerpt: e.target.value })}
                      placeholder="Brief summary for archive page..."
                      className="w-full rounded-xl border-2 border-gray-50 bg-gray-50/50 p-4 font-medium text-sm focus:border-primary focus:bg-white outline-none transition-all"
                    />
                  </div>

                  <div className="space-y-4">
                    <label className="text-xs font-black text-gray-400 uppercase tracking-widest">Full Content</label>
                    <RichTextEditor 
                      content={editingPost?.content || ''}
                      onChange={(html) => setEditingPost({ ...editingPost, content: html })}
                      placeholder="Start writing your article..."
                    />
                  </div>

                  <div className="pt-6 border-t border-gray-100 space-y-4">
                    <div className="flex items-center gap-2 mb-2">
                        <Icons.Share2 className="h-4 w-4 text-primary" />
                        <h4 className="text-sm font-black text-gray-900 uppercase tracking-tight">SEO Settings (Custom Meta)</h4>
                    </div>
                    <div className="grid md:grid-cols-2 gap-4">
                        <div className="space-y-1">
                            <label className="text-[10px] font-bold text-gray-400 uppercase">Meta Title</label>
                            <input 
                                value={editingPost?.seo?.title || ''}
                                onChange={e => setEditingPost({ ...editingPost, seo: { ...editingPost.seo, title: e.target.value } })}
                                className="w-full rounded-[8px] border border-gray-100 p-3 text-sm focus:border-primary outline-none"
                                placeholder="SEO Browser Title"
                            />
                        </div>
                        <div className="space-y-1">
                            <label className="text-[10px] font-bold text-gray-400 uppercase">Meta Description</label>
                            <textarea 
                                value={editingPost?.seo?.description || ''}
                                onChange={e => setEditingPost({ ...editingPost, seo: { ...editingPost.seo, description: e.target.value } })}
                                className="w-full rounded-[8px] border border-gray-100 p-3 text-sm focus:border-primary outline-none"
                                rows={2}
                                placeholder="Short SEO description..."
                            />
                        </div>
                    </div>
                  </div>

                  <button type="submit" className="w-full bg-primary hover:bg-primary-hover text-white py-3 rounded-lg font-semibold text-xs transition-colors cursor-pointer">
                    Save Article
                  </button>
                </form>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {isAiModalOpen && (
            <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsAiModalOpen(false)}
                className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
              />
              <motion.div 
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl p-8 space-y-6"
              >
                <div className="flex justify-between items-center">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <h3 className="text-xl font-black text-gray-900">AI Magic Writer</h3>
                  </div>
                  <button onClick={() => setIsAiModalOpen(false)} className="text-gray-400 hover:text-gray-900">
                    <Icons.X className="h-6 w-6" />
                  </button>
                </div>

                <div className="space-y-4">
                  <p className="text-sm text-gray-500 font-medium leading-relaxed">
                    Tell the AI what you want to write about. Be specific for better results (e.g., "Write a guide about the best waterfalls in Ubud for 2024").
                  </p>
                  <textarea 
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="Describe your article ideas..."
                    className="w-full h-32 rounded-2xl border-2 border-gray-50 bg-gray-50/50 p-4 font-medium text-sm focus:border-primary focus:bg-white outline-none transition-all resize-none"
                    disabled={isGenerating}
                  />
                  
                  <button 
                    onClick={handleGenerateBlog}
                    disabled={isGenerating || !aiPrompt.trim()}
                    className="w-full bg-primary hover:bg-primary-hover text-white py-3 rounded-lg font-semibold text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isGenerating ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Generating...
                      </>
                    ) : (
                      <>
                        <Wand2 className="h-4 w-4" /> Generate Magic Content
                      </>
                    )}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const GuideManager = () => {
    const [guides, setGuides] = useState<Guide[]>([]);
    const [loading, setLoading] = useState(true);
    const [name, setName] = useState('');
    const [whatsapp, setWhatsapp] = useState('');
    const [editingGuide, setEditingGuide] = useState<Guide | null>(null);
    const [guideSearch, setGuideSearch] = useState('');

    useEffect(() => {
      if (!currentUserProfile) return;
      const isSupplier = currentUserProfile.role === 'supplier';
      
      let q;
      if (isSupplier) {
        q = query(collection(db, 'guides'), where('supplierId', '==', currentUserProfile.uid), orderBy('name', 'asc'));
      } else {
        q = query(collection(db, 'guides'), orderBy('name', 'asc'));
      }

      const unsubscribe = onSnapshot(q, 
        (snapshot) => {
          setGuides(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Guide)));
          setLoading(false);
        },
        (error) => {
          console.error("Guide fetch error:", error);
          // Fallback if index missing
          if (isSupplier) {
            onSnapshot(query(collection(db, 'guides'), where('supplierId', '==', currentUserProfile.uid)), (snap) => {
               setGuides(snap.docs.map(d => ({ id: d.id, ...d.data() } as Guide)));
            });
          }
          setLoading(false);
        }
      );
      return unsubscribe;
    }, [currentUserProfile?.uid]);

    const handleSubmit = async (e: FormEvent) => {
      e.preventDefault();
      if (!currentUserProfile) return;

      try {
        if (editingGuide) {
          await updateDoc(doc(db, 'guides', editingGuide.id), {
            name,
            whatsapp,
          });
          setEditingGuide(null);
        } else {
          await addDoc(collection(db, 'guides'), {
            name,
            whatsapp,
            isActive: true,
            supplierId: currentUserProfile.role === 'supplier' ? currentUserProfile.uid : null,
            createdByAdmin: isManagerOrBoss(currentUserProfile.role, currentUserProfile.email)
          });
        }
        setName('');
        setWhatsapp('');
      } catch (err) {
        handleFirestoreError(err, 'write' as any, editingGuide ? `guides/${editingGuide.id}` : 'guides');
      }
    };

    const toggleActive = async (guide: Guide) => {
      await updateDoc(doc(db, 'guides', guide.id), { isActive: !guide.isActive });
    };

    const handleDelete = async (id: string) => {
      const guideObj = guides.find((g) => g.id === id);
      if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
        setPendingDeleteTarget({
          targetCollection: 'guides',
          targetId: id,
          targetLabel: `Guide: ${guideObj?.name || id}`,
        });
        return;
      }
      if (confirm("Delete this guide?")) {
        try {
          await deleteDoc(doc(db, 'guides', id));
          logSystemEvent({
            category: 'user',
            action: 'Guide Deleted',
            entityType: 'guides',
            entityId: id,
            summary: `Deleted guide "${guideObj?.name || id}"`,
            actorProfile: currentUserProfile,
            severity: 'warning',
          });
          alert("Guide deleted successfully");
        } catch (error) {
          console.error("Delete failed", error);
          alert("Failed to delete guide. Check permissions.");
        }
      }
    };

    if (loading) return <div className="flex justify-center p-20"><Icons.Loader2 className="animate-spin text-primary" /></div>;

    const filteredGuidesList = guides.filter((g) => {
      const q = guideSearch.trim().toLowerCase();
      if (!q) return true;
      return (
        (g.name || '').toLowerCase().includes(q) ||
        (g.whatsapp || '').toLowerCase().includes(q)
      );
    });

    return (
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Drivers & Guides</h2>
            <p className="text-gray-500 font-medium text-sm">Manage your field team and their contact details.</p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={guideSearch}
              onChange={(e) => setGuideSearch(e.target.value)}
              placeholder="Search existing guide or WhatsApp..."
              className="w-full pl-9 pr-8 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-primary outline-none transition-colors"
            />
            {guideSearch && (
              <button
                type="button"
                onClick={() => setGuideSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="bg-white p-6 rounded-[20px] border border-gray-100 shadow-sm flex flex-col md:flex-row gap-4">
          <div className="flex-1 space-y-1">
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">Full Name</label>
            <input 
              required
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="e.g. Ketut Wijaya"
              className="w-full rounded-xl border border-gray-100 p-4 font-bold text-sm focus:border-primary outline-none transition-all bg-gray-50/50"
            />
          </div>
          <div className="flex-1 space-y-1">
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest px-1">WhatsApp Number</label>
            <input 
              required
              value={whatsapp}
              onChange={e => setWhatsapp(e.target.value)}
              placeholder="e.g. 628123456789"
              className="w-full rounded-xl border border-gray-100 p-4 font-bold text-sm focus:border-primary outline-none transition-all bg-gray-50/50"
            />
          </div>
          <div className="flex gap-2 self-end h-[58px]">
            <button type="submit" className="bg-primary hover:bg-primary-hover text-white px-6 py-2.5 rounded-lg font-semibold text-xs transition-colors cursor-pointer">
              {editingGuide ? 'Update' : 'Add'} Driver/Guide
            </button>
            {editingGuide && (
              <button 
                type="button" 
                onClick={() => {
                  setEditingGuide(null);
                  setName('');
                  setWhatsapp('');
                }} 
                className="bg-gray-100 text-gray-500 px-6 py-4 rounded-xl font-black text-xs uppercase tracking-widest hover:bg-gray-200 transition-all"
              >
                Cancel
              </button>
            )}
          </div>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredGuidesList.map(guide => (
            <div key={guide.id} className="bg-white p-6 rounded-[20px] border border-gray-100 shadow-sm hover:border-primary/50 transition-all group">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-4">
                  <div className="h-12 w-12 rounded-full bg-orange-50 flex items-center justify-center text-primary font-black border border-orange-100">
                    {guide.name.charAt(0)}
                  </div>
                  <div>
                    <h4 className="font-black text-gray-900">{guide.name}</h4>
                    <a 
                      href={`https://wa.me/${guide.whatsapp}`} 
                      target="_blank" 
                      rel="noreferrer"
                      className="text-xs font-bold text-primary hover:underline flex items-center gap-1 mt-0.5"
                    >
                      <Phone className="h-3 w-3" /> +{guide.whatsapp}
                    </a>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                   <button 
                      onClick={() => {
                        setEditingGuide(guide);
                        setName(guide.name);
                        setWhatsapp(guide.whatsapp);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="p-2 text-primary hover:bg-orange-50 rounded-lg transition-all"
                      title="Edit"
                   >
                      <Icons.Edit2 className="h-4 w-4" />
                   </button>
                   <button 
                      onClick={() => toggleActive(guide)}
                      className={cn(
                        "p-2 rounded-lg transition-all",
                        guide.isActive ? "text-primary bg-orange-50 border border-orange-100" : "text-gray-400 bg-gray-50 border border-gray-100"
                      )}
                      title={guide.isActive ? "Active" : "Inactive"}
                   >
                      <CheckCheck className="h-4 w-4" />
                   </button>
                   <button onClick={() => handleDelete(guide.id)} className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all">
                      <Trash2 className="h-4 w-4" />
                   </button>
                </div>
              </div>
            </div>
          ))}
          {filteredGuidesList.length === 0 && (
            <div className="col-span-full p-20 text-center bg-gray-50/50 rounded-[20px] border border-gray-100 border-dashed">
               <p className="text-gray-400 font-bold text-xs uppercase tracking-widest">
                 {guideSearch.trim() ? 'No guides match your search.' : 'No guides or drivers registered yet.'}
               </p>
            </div>
          )}
        </div>
      </div>
    );
  };

  const LiveInventoryManager = () => {
    const [selectedTourId, setSelectedTourId] = useState<string>('all');
    const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), 'yyyy-MM-dd'));
    const [inventoryItems, setInventoryItems] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [isBulkOpen, setIsBulkOpen] = useState(false);
    const [editingCapacityId, setEditingCapacityId] = useState<string | null>(null);
    const [tempCapacity, setTempCapacity] = useState<number>(0);

    useEffect(() => {
      let q = query(collection(db, "inventory"));
      if (selectedTourId !== 'all') {
        q = query(collection(db, "inventory"), where("tourId", "==", selectedTourId));
      }
      
      const unsub = onSnapshot(q, (snapshot) => {
        const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        setInventoryItems(items);
      });
      return () => unsub();
    }, [selectedTourId]);

    const filteredInventory = useMemo(() => {
      // Map existing records by tourId + timeSlot
      const inventoryMap = new Map();
      inventoryItems.forEach(item => {
        if (item.date === selectedDate) {
          inventoryMap.set(`${item.tourId}_${item.timeSlot}`, item);
        }
      });

      // Show all tours or selected tour
      const toursToShow = selectedTourId === 'all' ? tours : tours.filter(t => t.id === selectedTourId);
      
      const dayRecords: any[] = [];
      toursToShow.forEach(tour => {
        const slots = tour.timeSlots?.length ? tour.timeSlots : ['daily'];
        slots.forEach(slot => {
          const existing = inventoryMap.get(`${tour.id}_${slot}`);
          if (existing) {
            dayRecords.push(existing);
          } else if (tour.maxCapacity || tour.slotCapacity) {
             dayRecords.push({
               id: `temp_${tour.id}_${slot}`,
               tourId: tour.id,
               date: selectedDate,
               timeSlot: slot,
               bookedCount: 0,
               maxCapacity: (tour.slotCapacity && slot !== 'daily') ? tour.slotCapacity : (tour.maxCapacity || 999),
               isPlaceholder: true
             });
          }
        });
      });

      return dayRecords;
    }, [inventoryItems, selectedDate, selectedTourId, tours]);

    const handleUpdateCapacity = async (item: any) => {
      if (tempCapacity < item.bookedCount) {
        alert("Capacity cannot be less than already booked spots.");
        return;
      }
      
      setLoading(true);
      try {
        const invId = item.isPlaceholder ? `${item.tourId}_${item.date}_${item.timeSlot}` : item.id;
        const invRef = doc(db, 'inventory', invId);
        
        if (item.isPlaceholder) {
          await setDoc(invRef, {
            tourId: item.tourId,
            date: item.date,
            timeSlot: item.timeSlot,
            bookedCount: 0,
            maxCapacity: tempCapacity,
            updatedAt: serverTimestamp()
          });
        } else {
          await updateDoc(invRef, {
            maxCapacity: tempCapacity,
            updatedAt: serverTimestamp()
          });
        }
        setEditingCapacityId(null);
      } catch (err) {
        console.error(err);
        alert("Failed to update capacity.");
      } finally {
        setLoading(false);
      }
    };

    return (
      <div className="space-y-8 font-sans">
        <div className="bg-white rounded-[10px] p-8 border border-gray-100 shadow-sm space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div className="space-y-1">
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Live <span className="text-primary tracking-normal">Inventory</span>
              </h2>
              <div className="flex items-center gap-2">
                <div className="h-2 w-2 rounded-full bg-orange-500 animate-pulse" />
                <p className="text-sm text-gray-500 font-medium tracking-tight">Real-time occupancy tracking for {selectedDate}</p>
              </div>
            </div>
            
            <div className="flex flex-wrap gap-4">
              <button 
                onClick={() => setIsBulkOpen(true)}
                className="px-6 py-3 bg-primary text-white rounded-[10px] text-[10px] font-black uppercase tracking-widest transition-all shadow-lg shadow-orange-100 flex items-center gap-2"
              >
                <PlusCircle className="h-4 w-4" /> Bulk Setup
              </button>
              <button 
                onClick={() => setSelectedDate(format(new Date(), 'yyyy-MM-dd'))}
                className="px-4 py-3 bg-gray-50 hover:bg-gray-100 rounded-[10px] text-[10px] font-black uppercase tracking-widest transition-all"
              >
                Today
              </button>
              <div className="space-y-2 w-full md:w-64">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Filter by Tour</label>
                <EntitySearchCombobox
                  size="sm"
                  options={[
                    { id: 'all', label: 'All Tours', category: 'Filter' },
                    ...tours.map((t) => ({
                      id: t.id,
                      label: t.title,
                      category: t.supplierName || 'Tour',
                      sublabel: [t.location, t.duration].filter(Boolean).join(' · ') || undefined,
                      keywords: `${t.title} ${t.location || ''} ${t.supplierName || ''}`,
                    })),
                  ]}
                  value={selectedTourId === 'all' ? '' : selectedTourId}
                  placeholder="Search existing tour..."
                  emptyLabel="No matching tours"
                  onSelect={(opt) => setSelectedTourId(opt && opt.id !== 'all' ? opt.id : 'all')}
                />
              </div>
              
              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">View Date</label>
                <input 
                  type="date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="bg-gray-50 border border-gray-100 rounded-[10px] px-4 py-3 text-xs font-bold focus:border-primary focus:bg-white outline-none transition-all"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
          {filteredInventory.map((item) => {
            const tour = tours.find(t => t.id === item.tourId);
            const remaining = Math.max(0, item.maxCapacity - item.bookedCount);
            const percentage = Math.min(100, Math.round((item.bookedCount / item.maxCapacity) * 100));
            
            return (
              <div key={item.id} className={cn(
                "bg-white rounded-[15px] border p-6 shadow-sm hover:shadow-md transition-all group",
                item.isPlaceholder ? "border-gray-50 opacity-80" : "border-orange-100"
              )}>
                <div className="flex justify-between items-start mb-4">
                  <div className={cn(
                    "h-10 w-10 rounded-xl flex items-center justify-center group-hover:scale-110 transition-transform",
                    item.isPlaceholder ? "bg-gray-50 text-gray-400" : "bg-orange-50 text-primary"
                  )}>
                    <Icons.Database className="h-5 w-5" />
                  </div>
                  <div className={cn(
                    "px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest",
                    remaining === 0 ? "bg-red-50 text-red-600 border border-red-100" :
                    remaining <= 5 ? "bg-orange-50 text-orange-600 border border-orange-100" :
                    "bg-orange-50 text-primary border border-orange-100"
                  )}>
                    {remaining === 0 ? 'Sold Out' : `${remaining} Spots Left`}
                  </div>
                </div>

                <h3 className="font-black text-gray-900 leading-tight mb-1 line-clamp-1">{tour?.title || 'Unknown Tour'}</h3>
                <div className="flex items-center gap-2 mb-4">
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{item.date}</span>
                  <div className="h-1 w-1 rounded-full bg-gray-200" />
                  <span className="text-[10px] font-black text-primary uppercase tracking-widest">{item.timeSlot}</span>
                </div>

                <div className="space-y-3">
                  <div className="flex justify-between text-xs font-bold text-gray-500">
                    <span>{item.isPlaceholder ? 'Available' : 'Occupancy'}</span>
                    {editingCapacityId === item.id ? (
                      <div className="flex items-center gap-2">
                        <input 
                          type="number"
                          autoFocus
                          value={tempCapacity}
                          onChange={(e) => setTempCapacity(parseInt(e.target.value) || 0)}
                          className="w-16 bg-gray-50 border border-orange-500 rounded px-1 py-0.5 text-center text-xs font-bold outline-none"
                        />
                        <button onClick={() => handleUpdateCapacity(item)} disabled={loading} className="text-orange-500 p-0.5 hover:bg-orange-50 rounded">
                          {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                        </button>
                        <button onClick={() => setEditingCapacityId(null)} className="text-red-400 p-0.5 hover:bg-red-50 rounded">
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <div 
                        onClick={() => {
                          setTempCapacity(item.maxCapacity);
                          setEditingCapacityId(item.id);
                        }}
                        className="text-gray-900 cursor-pointer hover:bg-gray-50 px-1 rounded transition-colors"
                        title="Click to edit capacity"
                      >
                        {item.bookedCount} / {item.maxCapacity}
                      </div>
                    )}
                  </div>
                  <div className="h-2 w-full bg-gray-50 rounded-full overflow-hidden border border-gray-100">
                    <div 
                      className={cn(
                        "h-full transition-all duration-1000",
                        percentage > 90 ? "bg-red-500" : percentage > 70 ? "bg-orange-500" : "bg-primary"
                      )} 
                      style={{ width: `${percentage}%` }}
                    />
                  </div>
                </div>

                <div className="mt-6 pt-6 border-t border-gray-50 flex items-center justify-between">
                   {item.isPlaceholder ? (
                     <div className="text-[9px] font-black text-orange-400 uppercase tracking-widest flex items-center gap-1">
                       <Icons.CheckCircle2 className="h-3 w-3" /> Fully Available
                     </div>
                   ) : (
                     <button 
                       onClick={() => {
                          if (confirm(`Reset inventory for ${tour?.title} on ${item.date}?`)) {
                             updateDoc(doc(db, "inventory", item.id), { bookedCount: 0 });
                          }
                       }}
                       className="text-[9px] font-black text-red-400 uppercase tracking-widest hover:text-red-600 transition-colors"
                     >
                       Reset Count
                     </button>
                   )}
                   <div className="text-[9px] font-black text-gray-200 uppercase tracking-widest">
                     ID: {tour?.id?.substring(0, 4)}
                   </div>
                </div>
              </div>
            );
          })}
          
          {filteredInventory.length === 0 && (
            <div className="col-span-full bg-white p-20 rounded-[15px] border border-dashed border-gray-200 text-center">
              <Icons.Database className="h-10 w-10 text-gray-200 mx-auto mb-4" />
              <p className="text-gray-400 font-bold uppercase text-xs tracking-widest">No tours found with capacity limits.</p>
              <p className="text-[10px] text-gray-400 mt-1 italic">Set a Daily Capacity in the Pricing tab of a tour to track inventory.</p>
            </div>
          )}
        </div>

        <BulkAvailabilityModal 
          isOpen={isBulkOpen}
          onClose={() => setIsBulkOpen(false)}
          tours={tours}
        />
      </div>
    );

  };

  const BookingManager = ({ initialView }: { initialView?: 'list' | 'daily' | 'calendar' }) => {
    return (
      <BookingManagementPanel
        setGlobalSelectedBooking={setGlobalSelectedBooking}
        setOriginalBooking={setOriginalBooking}
        setIsBookingDetailOpen={setIsBookingDetailOpen}
        setIsEditingTrip={setIsEditingTrip}
        setBookingDetailFocusField={setBookingDetailFocusField}
        setAssignBooking={setAssignBooking}
        setIsAssignOpen={setIsAssignOpen}
        handlePrintManifest={handlePrintManifest}
        updateBookingStatus={updateBookingStatus}
        handleDeleteBooking={handleDeleteBooking}
        allGuides={allGuides}
        currentUserProfile={currentUserProfile}
        effectiveRole={effectiveRole}
        bookings={bookings}
        wristbands={wristbands}
        initialView={initialView}
        initialNfcFilter={bookingInitialNfcFilter}
        initialNfcFilterToken={bookingNfcFilterToken}
        initialWriteBookingId={bookingAutoWriteId || undefined}
        initialPhysicalBandId={nfcTargetPhysicalBandId || undefined}
        onClearInitialWrite={() => setBookingAutoWriteId('')}
        onClearPhysicalBandId={() => setNfcTargetPhysicalBandId('')}
        tours={tours}
        commSettings={commSettings}
      />
    );
  };

  const InquiryManager = () => {
    const [filterStatus, setFilterStatus] = useState<string>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedInquiry, setSelectedInquiry] = useState<Inquiry | null>(null);

    const filteredInquiries = useMemo(() => {
      return inquiries
        .filter(i => filterStatus === 'all' || i.status === filterStatus)
        .filter(i => {
           if (!searchQuery.trim()) return true;
           const q = searchQuery.toLowerCase();
           return (
             i.userName.toLowerCase().includes(q) ||
             i.userEmail.toLowerCase().includes(q) ||
             (i.planTitle || '').toLowerCase().includes(q)
           );
        });
    }, [filterStatus, searchQuery]);

    const updateInquiryStatus = async (id: string, status: Inquiry['status']) => {
      try {
        await updateDoc(doc(db, 'inquiries', id), { 
          status,
          updatedAt: serverTimestamp()
        });
      } catch (err) {
        console.error("Failed to update inquiry status:", err);
        alert("Failed to update status. Check permissions.");
      }
    };

    const handleDeleteInquiry = async (id: string) => {
      const inq = inquiries.find((i) => i.id === id);
      if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
        setPendingDeleteTarget({
          targetCollection: 'inquiries',
          targetId: id,
          targetLabel: `Inquiry: ${inq?.userName || id}`,
        });
        return;
      }
      if (confirm("Are you sure you want to delete this inquiry?")) {
        try {
          await deleteDoc(doc(db, 'inquiries', id));
          logSystemEvent({
            category: 'booking',
            action: 'Inquiry Deleted',
            entityType: 'inquiries',
            entityId: id,
            summary: `Deleted trip inquiry from ${inq?.userName || id}`,
            actorProfile: currentUserProfile,
            severity: 'warning',
          });
        } catch (err) {
          console.error("Failed to delete inquiry:", err);
          alert("Failed to delete inquiry.");
        }
      }
    };

    return (
      <div className="space-y-6">
        <div className="bg-white rounded-[10px] p-8 border border-gray-100 shadow-sm space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div>
              <h2 className="text-2xl font-black text-gray-900 tracking-tight uppercase">Trip Inquiries</h2>
              <p className="text-sm text-gray-500 font-medium">Manage user-generated AI travel plans and follow ups.</p>
            </div>
            <div className="relative flex-1 max-w-md">
              <Icons.Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input 
                placeholder="Search inquiries..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-gray-50 border-2 border-transparent rounded-xl text-sm font-bold focus:border-primary focus:bg-white outline-none transition-all"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-4 border-t border-gray-50">
            {['all', 'new', 'followed_up', 'converted', 'cancelled'].map(s => (
              <button 
                key={s}
                onClick={() => setFilterStatus(s)}
                className={cn(
                  "px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all",
                  filterStatus === s ? "bg-primary text-white" : "bg-gray-50 text-gray-400 hover:bg-gray-100"
                )}
              >
                {s.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                <th className="px-5 py-3 text-xs font-semibold text-slate-500">Date</th>
                <th className="px-5 py-3 text-xs font-semibold text-slate-500">Customer</th>
                <th className="px-5 py-3 text-xs font-semibold text-slate-500">Plan Details</th>
                <th className="px-5 py-3 text-xs font-semibold text-slate-500">Status</th>
                <th className="px-5 py-3 text-xs font-semibold text-slate-500 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {filteredInquiries.map(inquiry => (
                <tr key={inquiry.id} className="hover:bg-gray-50/50 transition-colors group">
                  <td className="px-6 py-4">
                    <div className="flex flex-col">
                      <span className="text-xs font-black text-gray-900 uppercase">
                        {inquiry.createdAt?.toDate ? format(inquiry.createdAt.toDate(), 'dd MMM yyyy') : 'Recently'}
                      </span>
                      <span className="text-[10px] text-gray-400 font-bold">
                        {inquiry.createdAt?.toDate ? format(inquiry.createdAt.toDate(), 'HH:mm') : '-'}
                      </span>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex flex-col">
                      <span className="text-sm font-black text-gray-900 group-hover:text-primary transition-colors">{inquiry.userName}</span>
                      <span className="text-[10px] text-gray-400 font-bold">{inquiry.userEmail}</span>
                      {inquiry.userPhone && <span className="text-[9px] text-primary font-black mt-1">{inquiry.userPhone}</span>}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="max-w-xs">
                      <span className="text-xs font-black text-gray-900 block truncate">{inquiry.planTitle}</span>
                      <p className="text-[10px] text-gray-400 font-medium line-clamp-1 mt-0.5">{inquiry.summary}</p>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className={cn(
                      "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest",
                      inquiry.status === 'new' ? "bg-blue-50 text-blue-600" :
                      inquiry.status === 'followed_up' ? "bg-amber-50 text-amber-600" :
                      inquiry.status === 'converted' ? "bg-orange-50 text-primary" :
                      "bg-gray-50 text-gray-400"
                    )}>
                      <div className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        inquiry.status === 'new' ? "bg-blue-500" :
                        inquiry.status === 'followed_up' ? "bg-amber-500" :
                        inquiry.status === 'converted' ? "bg-orange-500" :
                        "bg-gray-500"
                      )} />
                      {inquiry.status.replace('_', ' ')}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex justify-center gap-2">
                      <button 
                        onClick={() => setSelectedInquiry(inquiry)}
                        className="p-2 text-gray-400 hover:text-primary hover:bg-orange-50 rounded-lg transition-all"
                        title="View Full Plan"
                      >
                        <Icons.ExternalLink className="h-4 w-4" />
                      </button>
                      <button 
                        onClick={async () => {
                          const msg = `Hello ${inquiry.userName}, I saw your generated trip plan: ${inquiry.planTitle}. I'd love to help you customize it!`;
                          try {
                            await sendCustomWhatsApp(inquiry.userPhone || '', msg);
                            updateInquiryStatus(inquiry.id, 'followed_up');
                            alert("Follow-up message sent successfully via Whapi!");
                          } catch (err) {
                            console.error('[WhatsApp] API Error:', err);
                            const link = getWhatsAppLink(inquiry.userPhone || '', msg);
                            window.open(link, '_blank');
                          }
                        }}
                        className="p-2 text-orange-500 hover:bg-orange-50 rounded-lg transition-all"
                        title="Follow up via WhatsApp API"
                      >
                        <Icons.MessageSquare className="h-4 w-4" />
                      </button>
                      <select 
                        value={inquiry.status}
                        onChange={(e) => updateInquiryStatus(inquiry.id, e.target.value as any)}
                        className="text-[9px] font-black uppercase tracking-widest bg-gray-50 border-none rounded-lg px-2 py-1 outline-none text-gray-500 cursor-pointer"
                      >
                        <option value="new">Mark New</option>
                        <option value="followed_up">Followed Up</option>
                        <option value="converted">Converted</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                      <button 
                        onClick={() => handleDeleteInquiry(inquiry.id)}
                        className="p-2 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-all"
                        title="Delete"
                      >
                        <Icons.Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredInquiries.length === 0 && (
            <div className="p-20 text-center text-gray-400 font-bold uppercase text-xs tracking-widest border-t border-gray-50">
              No inquiries found.
            </div>
          )}
        </div>

        {/* Inquiry Detail Modal */}
        <AnimatePresence>
          {selectedInquiry && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
              onClick={() => setSelectedInquiry(null)}
            >
              <motion.div 
                initial={{ scale: 0.9, opacity: 0, y: 20 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.9, opacity: 0, y: 20 }}
                className="bg-white w-full max-w-4xl max-h-[90vh] rounded-[20px] shadow-2xl overflow-hidden flex flex-col"
                onClick={e => e.stopPropagation()}
              >
                <div className="bg-slate-50 px-6 py-5 border-b border-slate-200 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-3.5">
                    <div className="h-10 w-10 bg-brand-soft border border-brand-border rounded-lg flex items-center justify-center text-primary">
                      <Icons.Map className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-slate-900 tracking-tight">{selectedInquiry.planTitle}</h3>
                      <p className="text-slate-500 font-medium text-xs mt-0.5">AI Generated Itinerary Inquiry</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setSelectedInquiry(null)}
                    className="h-8 w-8 bg-white border border-slate-200 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <Icons.X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-10 space-y-10 scrollbar-hide">
                  <div className="grid md:grid-cols-2 gap-10">
                    <div className="space-y-6">
                      <div>
                        <h4 className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-4">Customer Profile</h4>
                        <div className="bg-gray-50 rounded-2xl p-6 border border-gray-100 space-y-4">
                          <div className="flex justify-between items-center py-2 border-b border-gray-200/50">
                            <span className="text-xs font-bold text-gray-500">Name</span>
                            <span className="text-sm font-black text-gray-900">{selectedInquiry.userName}</span>
                          </div>
                          <div className="flex justify-between items-center py-2 border-b border-gray-200/50">
                            <span className="text-xs font-bold text-gray-500">Email</span>
                            <span className="text-sm font-black text-gray-900">{selectedInquiry.userEmail}</span>
                          </div>
                          <div className="flex justify-between items-center py-2">
                            <span className="text-xs font-bold text-gray-500">Phone</span>
                            <span className="text-sm font-black text-primary">{selectedInquiry.userPhone || 'Not Provided'}</span>
                          </div>
                        </div>
                      </div>

                      <div>
                        <h4 className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-4">Trip Preferences</h4>
                        <div className="bg-orange-50/30 rounded-2xl p-6 border border-orange-100/50 grid grid-cols-2 gap-4">
                          {selectedInquiry.formData && Object.entries(selectedInquiry.formData).map(([key, value]) => {
                            if (['name', 'email', 'phone', 'isConsent'].includes(key)) return null;
                            const labels: Record<string, string> = {
                              from: 'Traveling From',
                              tripTiming: 'Trip Timing',
                              duration: 'Duration (Days)',
                              persons: 'Number of People',
                              interests: 'Interests',
                              places: 'Preferred Places',
                              food: 'Food Preferences',
                              hotspots: 'Must Visit',
                              experience: 'Vibe/Experience',
                              hotelType: 'Hotel Style',
                              budget: 'Budget Range'
                            };
                            return (
                              <div key={key} className="space-y-1">
                                <p className="text-[8px] font-black text-primary uppercase tracking-widest leading-none">{labels[key] || key}</p>
                                <p className="text-xs font-extrabold text-gray-900 capitalize">{String(value)}</p>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-6">
                      <h4 className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                        <Icons.Sparkles className="h-3 w-3 text-amber-500" />
                        AI Summary
                      </h4>
                      <div className="bg-amber-50/30 rounded-2xl p-6 border border-amber-100/50">
                        <p className="text-sm font-bold text-gray-800 leading-relaxed italic">
                          "{selectedInquiry.summary}"
                        </p>
                      </div>
                      
                      <div className="pt-4 border-t border-gray-100 mt-6">
                         <h4 className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-4">Full Itinerary</h4>
                         <div className="space-y-4 max-h-[500px] overflow-y-auto pr-2 scrollbar-thin scrollbar-thumb-gray-100 scrollbar-track-transparent">
                            {selectedInquiry.itinerary?.dailyPlans?.map((day: any, idx: number) => (
                              <div key={idx} className="p-4 bg-white border border-gray-100 rounded-xl shadow-sm hover:border-primary/20 transition-colors">
                                <h5 className="text-xs font-black text-gray-900 mb-2 flex items-center gap-2">
                                  <span className="h-5 w-5 rounded bg-primary/10 text-primary flex items-center justify-center text-[10px]">D{day.day}</span>
                                  {day.title}
                                </h5>
                                <div className="space-y-2 ml-7 border-l-2 border-gray-50 pl-4 py-1">
                                   {day.activities?.map((activity: any, aIdx: number) => (
                                     <div key={aIdx} className="space-y-0.5">
                                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-tight">{activity.time}</p>
                                        <p className="text-[11px] text-gray-700 font-bold leading-tight">{activity.title}</p>
                                        <p className="text-[10px] text-gray-500 font-medium leading-relaxed italic">{activity.description}</p>
                                     </div>
                                   ))}
                                   {day.accommodationRecommendation && (
                                     <div className="mt-3 p-2 bg-orange-50/50 rounded-lg border border-orange-100/50">
                                       <p className="text-[8px] font-black text-primary uppercase tracking-widest">Recommended Stay</p>
                                       <p className="text-[10px] font-bold text-gray-900">{day.accommodationRecommendation.name}</p>
                                     </div>
                                   )}
                                </div>
                              </div>
                            ))}
                            {!selectedInquiry.itinerary?.dailyPlans && (
                              <p className="text-xs text-gray-400 italic">Itinerary details missing or in legacy format.</p>
                            )}
                         </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="p-8 bg-gray-50 border-t border-gray-100 shrink-0 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Inquiry ID:</span>
                    <code className="text-xs font-bold text-gray-600 bg-white px-3 py-1 rounded-lg border border-gray-200">
                      {selectedInquiry.id}
                    </code>
                  </div>
                  <div className="flex gap-4">
                    <button 
                      onClick={() => setSelectedInquiry(null)}
                      className="px-6 py-3 rounded-xl font-black text-xs text-gray-500 hover:bg-gray-100 transition-all uppercase tracking-widest"
                    >
                      Close Window
                    </button>
                    <button 
                      onClick={async () => {
                        const msg = `Hi ${selectedInquiry.userName}, I'm following up on your ${selectedInquiry.planTitle} trip plan!`;
                        try {
                          await sendCustomWhatsApp(selectedInquiry.userPhone || '', msg);
                          alert("Follow-up sent successfully via Whapi!");
                        } catch (err) {
                          console.error('[WhatsApp] API Error:', err);
                          window.open(getWhatsAppLink(selectedInquiry.userPhone || '', msg), '_blank');
                        }
                      }}
                      className="px-5 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-lg font-semibold text-xs transition-colors flex items-center gap-2 cursor-pointer"
                    >
                      <Icons.Send className="h-4 w-4" /> Send Offer
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-[#F7F6F2] text-slate-950 relative">
      <AdminSidebar
        menuItems={menuItems}
        activeMenu={activeMenu}
        expandedMenu={expandedMenu}
        setExpandedMenu={setExpandedMenu}
        isSidebarOpen={isSidebarOpen}
        setIsSidebarOpen={setIsSidebarOpen}
        onSelectMenu={(menuId, parentGroupId) => {
          setSelectedPartner(null);
          setExpandedMenu(parentGroupId ?? null);
          if (menuId === 'tours') {
            resetForm();
            setActiveTab('basic');
            setActiveMenu('tours');
          } else if (menuId === 'nfc-write') {
            setNfcTargetBookingId('');
            setNfcTargetSlotIndex(undefined);
            setActiveMenu('nfc-write');
          } else {
            setActiveMenu(menuId as MenuId);
          }
          if (typeof window !== 'undefined' && window.innerWidth < 768) {
            setIsSidebarOpen(false);
          }
        }}
        onLogout={handleLogout}
        userRole={currentUserProfile?.role}
        effectiveRole={effectiveRole}
        realRole={realRole}
        pendingApprovalsCount={pendingDeleteRequests.length}
        newInquiriesCount={inquiries.filter((i) => i.status === 'new').length}
        pendingBookingsCount={bookings.filter((b) => b.status === 'pending').length}
        availableRoleViews={canSwitchRoleView ? availableRoleViews : undefined}
        onSelectRoleView={
          canSwitchRoleView
            ? (roleId) => {
                const next = roleId as NormalizedRole;
                setViewAsRole(next === realRole ? null : next);
                setShowClassicDashboard(false);
                setActiveMenu(
                  getDefaultMenuForRole(
                    next,
                    next === realRole ? currentUserProfile?.email : undefined
                  ) as MenuId
                );
              }
            : undefined
        }
        userName={currentUserProfile?.displayName || auth.currentUser?.displayName}
        userEmail={currentUserProfile?.email || auth.currentUser?.email}
        userPhotoUrl={currentUserProfile?.photoURL || auth.currentUser?.photoURL}
      />

      {/* Main Content */}
      <main
        className={cn(
          'flex-1 transition-all duration-200 min-h-screen min-w-0 overflow-x-clip pb-16 md:pb-0 bg-[#F7F6F2]',
          isSidebarOpen ? 'md:pl-[244px]' : 'md:pl-[72px]'
        )}
      >
        {/* Sleek Socmatix-Style Top Header */}
        <header className="sticky top-0 z-30 bg-[#F7F6F2]/95 backdrop-blur-xs border-b border-[#E8E6E1] px-3 sm:px-4 md:px-8 h-16 flex items-center justify-between gap-2 sm:gap-3">
          {/* Left: Mobile Menu + Icon & Page Title */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              aria-label="Toggle sidebar menu"
              className="md:hidden h-9 w-9 rounded-xl bg-white border border-[#E6E4DD] flex items-center justify-center text-slate-800 hover:text-slate-950 hover:bg-[#EEEDE8] transition-colors cursor-pointer shrink-0"
            >
              <Icons.Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <Icons.Home className="h-4 w-4 text-slate-700 shrink-0 hidden sm:block" strokeWidth={2} />
              <h2 className="text-sm sm:text-base md:text-lg font-bold tracking-tight text-slate-950 truncate">
                {activeMenuItemLabel}
              </h2>
            </div>
          </div>

          {/* Center: Sleek Pill Quick Search Bar (Socmatix style) */}
          <div className="hidden md:flex flex-1 max-w-xs lg:max-w-sm mx-4">
            <button
              type="button"
              onClick={() => setActiveMenu('bookings')}
              className="w-full h-9 px-3.5 rounded-full bg-white border border-[#E6E4DD] hover:border-slate-300 shadow-2xs flex items-center justify-between gap-2 text-xs text-slate-500 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2 truncate">
                <Icons.Sparkles className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span className="truncate">Quick search booking, band...</span>
              </span>
              <span className="text-[11px] font-medium text-slate-400 shrink-0">⌘K</span>
            </button>
          </div>

          {/* Right: Sleek Action Pills + Bell + Avatar */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Compact Role Switcher on Mobile/Tablet */}
            {canSwitchRoleView && availableRoleViews.length > 1 && (
              <select
                aria-label="Switch Role Home View"
                value={effectiveRole}
                onChange={(e) => {
                  const next = e.target.value as NormalizedRole;
                  setViewAsRole(next === realRole ? null : next);
                  setShowClassicDashboard(false);
                  setActiveMenu(
                    getDefaultMenuForRole(
                      next,
                      next === realRole ? currentUserProfile?.email : undefined
                    ) as MenuId
                  );
                }}
                className="h-8 max-w-[118px] sm:max-w-none truncate rounded-full border border-[#E6E4DD] bg-white px-2.5 sm:px-3 text-xs font-semibold text-slate-800 cursor-pointer focus:outline-none focus:border-slate-900 shadow-2xs"
              >
                {availableRoleViews.map((rv) => (
                  <option key={rv.id} value={rv.id}>
                    Role: {rv.label}
                  </option>
                ))}
              </select>
            )}

            {/* Offline Queue Sync Pill */}
            {(!isAdminOnline || offlinePendingCount > 0) && (
              <button
                type="button"
                onClick={() => {
                  if (isAdminOnline && offlinePendingCount > 0) {
                    syncOfflineOpsNow();
                  }
                }}
                disabled={!isAdminOnline || isOfflineSyncing}
                className={cn(
                  'inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs font-semibold tabular-nums transition-colors',
                  !isAdminOnline
                    ? 'bg-red-50 text-red-700 border-red-200 cursor-default'
                    : 'bg-white text-slate-900 border-[#E6E4DD] hover:bg-[#EEEDE8] cursor-pointer'
                )}
              >
                {!isAdminOnline ? (
                  <Icons.WifiOff className="h-3.5 w-3.5 text-red-600" />
                ) : (
                  <Icons.RefreshCw className={cn('h-3.5 w-3.5 text-[#0F766E]', isOfflineSyncing && 'animate-spin')} />
                )}
                <span>
                  {!isAdminOnline
                    ? offlinePendingCount > 0
                      ? `Offline · ${offlinePendingCount}`
                      : 'Offline'
                    : isOfflineSyncing
                    ? 'Syncing...'
                    : `Sync ${offlinePendingCount}`}
                </span>
              </button>
            )}

            {/* Install App Pill */}
            <div className="hidden sm:block">
              <PWAInstallButton compact />
            </div>

            {/* + Write Pill */}
            <button
              type="button"
              onClick={() => {
                setBookingInitialNfcFilter('not_written');
                setBookingNfcFilterToken((t) => t + 1);
                setActiveMenu('bookings');
              }}
              className="hidden sm:inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-white hover:bg-[#EEEDE8] border border-[#E6E4DD] text-xs font-semibold text-slate-800 shadow-2xs transition-colors cursor-pointer"
            >
              <Icons.Plus className="h-3.5 w-3.5 text-slate-600" />
              <span>Write Band</span>
            </button>

            {/* Scan & Redeem Pill */}
            <button
              type="button"
              onClick={() => setActiveMenu('nfc-station')}
              className="hidden lg:inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-white hover:bg-[#EEEDE8] border border-[#E6E4DD] text-xs font-semibold text-slate-800 shadow-2xs transition-colors cursor-pointer"
            >
              <Icons.ScanLine className="h-3.5 w-3.5 text-[#0F766E]" />
              <span>Scan &amp; Redeem</span>
            </button>

            {/* Primary Dark Pill: + Booking */}
            <button
              type="button"
              onClick={() => setActiveMenu('bookings')}
              className="hidden sm:inline-flex items-center gap-1.5 h-8 px-4 rounded-full bg-slate-950 hover:bg-slate-800 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
            >
              <Icons.CalendarPlus className="h-3.5 w-3.5" />
              <span>Bookings</span>
            </button>

            {/* Unified Notification Center */}
            <div className="relative">
              <button
                onClick={() => setIsNotificationsOpen(!isNotificationsOpen)}
                aria-label="Notifications"
                className="relative h-8 w-8 rounded-full border border-[#E6E4DD] hover:bg-[#EEEDE8] text-slate-700 hover:text-slate-950 transition-colors bg-white flex items-center justify-center cursor-pointer shadow-2xs"
                title="Notifications"
              >
                <Icons.Bell className="h-4 w-4" />
                {inAppNotifications.some((n) => !n.read) && (
                  <span className="absolute -top-1 -right-1 bg-emerald-600 text-white text-[10px] font-bold h-4 min-w-[16px] px-1 rounded-full flex items-center justify-center border border-white tabular-nums">
                    {inAppNotifications.filter((n) => !n.read).length}
                  </span>
                )}
              </button>

              {isNotificationsOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setIsNotificationsOpen(false)} />
                  <div className="absolute right-0 mt-2 w-72 md:w-96 bg-white rounded-2xl border border-[#E6E4DD] shadow-lg z-50 p-4 overflow-hidden max-h-[450px] flex flex-col">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                      <div className="flex items-center gap-2">
                        <Icons.Bell className="h-4 w-4 text-slate-900" />
                        <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">Notifications</h4>
                      </div>
                      <div className="flex gap-3">
                        {inAppNotifications.length > 0 && (
                          <button
                            onClick={() => setInAppNotifications((prev) => prev.map((n) => ({ ...n, read: true })))}
                            className="text-xs font-semibold text-slate-700 hover:text-slate-950 hover:underline cursor-pointer"
                          >
                            Mark read
                          </button>
                        )}
                        <button
                          onClick={() => setInAppNotifications([])}
                          className="text-xs font-semibold text-red-600 hover:underline cursor-pointer"
                        >
                          Clear all
                        </button>
                      </div>
                    </div>

                    {!notificationPermissionGranted && (
                      <div className="mt-3 p-3 bg-[#F7F6F2] border border-[#E6E4DD] rounded-xl text-center">
                        <p className="text-xs text-slate-700 font-medium mb-2">Enable Push Alerts for instant booking updates.</p>
                        <button
                          onClick={requestNotificationPermission}
                          className="w-full bg-slate-950 text-white text-xs font-semibold py-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          Enable System Notifications
                        </button>
                      </div>
                    )}

                    <div className="mt-3 overflow-y-auto space-y-2 max-h-[260px] flex-1 pr-1">
                      {inAppNotifications.length === 0 ? (
                        <div className="py-6 text-center text-slate-600">
                          <Icons.Inbox className="h-7 w-7 mx-auto text-slate-400 mb-2" />
                          <p className="text-xs font-semibold text-slate-700">No notifications yet.</p>
                          <p className="text-xs font-normal text-slate-600 mt-0.5">Real-time alerts appear here when clients book.</p>
                        </div>
                      ) : (
                        inAppNotifications.map((notification) => (
                          <div
                            key={notification.id}
                            className={cn(
                              'p-3 rounded-xl border text-left transition-colors cursor-pointer',
                              notification.read ? 'bg-[#F7F6F2] border-[#E6E4DD]' : 'bg-white border-slate-300'
                            )}
                            onClick={() => {
                              setInAppNotifications((prev) =>
                                prev.map((n) => (n.id === notification.id ? { ...n, read: true } : n))
                              );
                              setActiveMenu(notification.url.includes('inquiries') ? 'inquiries' : 'bookings');
                              setIsNotificationsOpen(false);
                            }}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <h5 className="text-xs font-semibold text-slate-900 leading-tight">{notification.title}</h5>
                              {!notification.read && <span className="h-2 w-2 rounded-full bg-[#0F766E] shrink-0 mt-1" />}
                            </div>
                            <p className="text-xs text-slate-600 font-normal mt-1 leading-normal">{notification.body}</p>
                            <span className="text-[11px] text-slate-500 font-medium mt-1.5 block tabular-nums">
                              {new Date(notification.createdAt).toLocaleTimeString()}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* User Avatar Circle */}
            <button
              type="button"
              onClick={() => setActiveMenu('company-profile')}
              className="h-8 w-8 rounded-full bg-slate-950 text-white text-xs font-bold flex items-center justify-center shrink-0 cursor-pointer overflow-hidden"
              title={currentUserProfile?.displayName || currentUserProfile?.email || 'Account'}
            >
              {currentUserProfile?.photoURL ? (
                <img
                  src={currentUserProfile.photoURL}
                  alt=""
                  className="h-full w-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                (currentUserProfile?.displayName || currentUserProfile?.email || 'C').charAt(0).toUpperCase()
              )}
            </button>
          </div>
        </header>

        <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-5">
          {/* Sleek Sub-Tab Navigation for Consolidated Menu Sections (Zero Duplicated Sidebar Menus) */}
          {(() => {
            const subTabGroups: Array<{
              match: string[];
              tabs: Array<{ id: MenuId; label: string; badge?: number }>;
            }> = [
              {
                match: ['nfc-bands', 'nfc-activity'],
                tabs: [
                  { id: 'nfc-bands', label: 'Wristband Management' },
                  { id: 'nfc-activity', label: 'Wristband Log' },
                ],
              },
              {
                match: ['users-customers', 'inquiries', 'tickets', 'plugin-crm'],
                tabs: [
                  { id: 'users-customers', label: 'Guest List' },
                  {
                    id: 'inquiries',
                    label: 'Trip Inquiries',
                    badge: inquiries.filter((i) => i.status === 'new').length || undefined,
                  },
                  { id: 'tickets', label: 'Support Tickets' },
                  { id: 'plugin-crm', label: 'CRM Directory' },
                ],
              },
              {
                match: ['analytics', 'google-analytics'],
                tabs: [
                  { id: 'analytics', label: 'Executive & Channel Summary' },
                  { id: 'google-analytics', label: 'Traffic & Revenue Charts' },
                ],
              },
              {
                match: [
                  'all-tours',
                  'tours',
                  'inventory-manager',
                  'inventory-activities',
                  'inventory-meals',
                  'inventory-rentals',
                  'inventory-merchandise',
                  'categories',
                  'tour-types',
                  'locations',
                  'labels',
                  'addons',
                  'transports',
                  'timeslots',
                ],
                tabs: [
                  { id: 'all-tours', label: 'Tours & Redeemable Products' },
                  { id: 'categories', label: 'Categories' },
                  { id: 'locations', label: 'Locations' },
                  { id: 'transports', label: 'Transports' },
                  { id: 'addons', label: 'Global Add-Ons' },
                  { id: 'timeslots', label: 'Time Slots' },
                ],
              },
              {
                match: ['plugin-accounting', 'reports', 'coupons'],
                tabs: [
                  { id: 'plugin-accounting', label: 'Accounting Ledger' },
                  { id: 'reports', label: 'Revenue Reports' },
                  { id: 'coupons', label: 'Promo Coupons' },
                ],
              },
              {
                match: ['blog', 'pages', 'popups-manager', 'reviews', 'ai-hub'],
                tabs: [
                  { id: 'blog', label: 'Blog Articles' },
                  { id: 'pages', label: 'Static Pages' },
                  { id: 'popups-manager', label: 'Promo Popups' },
                  { id: 'reviews', label: 'Guest Reviews' },
                  { id: 'ai-hub', label: 'FAQ Hub' },
                ],
              },
              {
                match: [
                  'users',
                  'users-admins',
                  'users-suppliers',
                  'users-agents',
                  'suppliers',
                  'agents',
                  'guides',
                  'access-roles',
                  'company-profile',
                ],
                tabs: [
                  { id: 'users-admins', label: 'Staff & Accounts' },
                  { id: 'guides', label: 'Guides & Crew' },
                  { id: 'suppliers', label: 'Suppliers' },
                  { id: 'agents', label: 'Travel Agents' },
                  { id: 'access-roles', label: 'Access Roles (RBAC)' },
                  { id: 'company-profile', label: 'Company Profile' },
                ],
              },
              {
                match: [
                  'general-settings',
                  'ota-settings',
                  'payment-settings',
                  'communication',
                  'plugin-marketplace',
                  'enterprise-plugins',
                  'backup',
                ],
                tabs: [
                  { id: 'general-settings', label: 'General & Currency' },
                  { id: 'ota-settings', label: 'OTA Channels' },
                  { id: 'payment-settings', label: 'Payment Gateways' },
                  { id: 'communication', label: 'Email & WhatsApp' },
                  { id: 'plugin-marketplace', label: 'Modules' },
                  { id: 'backup', label: 'Backup & Reset' },
                ],
              },
            ];

            const activeGroup = subTabGroups.find((g) => g.match.includes(activeMenu));
            if (!activeGroup) return null;

            const isWristbandGroup = activeGroup.match.includes('nfc-bands');
            const showAddBandBtn =
              isWristbandGroup &&
              canRegisterPhysicalBand(
                effectiveRole,
                effectiveRole ? undefined : currentUserProfile?.email
              );

            return (
              <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
                <div
                  className={cn(
                    'flex items-center overflow-x-auto no-scrollbar',
                    isWristbandGroup
                      ? 'inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200/80 gap-1'
                      : 'gap-1.5'
                  )}
                >
                  {activeGroup.tabs.map((tab) => {
                    const isTabActive =
                      activeMenu === tab.id ||
                      (tab.id === 'all-tours' &&
                        [
                          'all-tours',
                          'tours',
                          'inventory-manager',
                          'inventory-activities',
                          'inventory-meals',
                          'inventory-rentals',
                          'inventory-merchandise',
                        ].includes(activeMenu)) ||
                      (tab.id === 'users-admins' &&
                        ['users', 'users-admins', 'users-suppliers', 'users-agents'].includes(activeMenu));

                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveMenu(tab.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer shrink-0',
                          isWristbandGroup
                            ? cn(
                                'px-3.5 py-2 rounded-lg',
                                isTabActive
                                  ? 'bg-white text-slate-900 shadow-2xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              )
                            : cn(
                                'px-3.5 py-2 rounded-full',
                                isTabActive
                                  ? 'bg-slate-950 text-white shadow-2xs'
                                  : 'bg-white text-slate-600 border border-[#E6E4DD] hover:bg-[#EAE8E1] hover:text-slate-950'
                              )
                        )}
                      >
                        <span>{tab.label}</span>
                        {typeof tab.badge === 'number' && tab.badge > 0 && (
                          <span
                            className={cn(
                              'px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums',
                              isTabActive ? 'bg-white/20 text-white' : 'bg-[#EEEDE8] text-slate-800'
                            )}
                          >
                            {tab.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {showAddBandBtn && (
                  <button
                    type="button"
                    onClick={() => {
                      if (activeMenu !== 'nfc-bands') setActiveMenu('nfc-bands');
                      setOpenAddBandModalToken((t) => t + 1);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer shadow-2xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add New Band</span>
                  </button>
                )}
              </div>
            );
          })()}

          {/* Operational Dashboard View ("Today") */}
          {activeMenu === 'dashboard' &&
            currentUserProfile?.role !== 'supplier' &&
            currentUserProfile?.role !== 'agent' && (
              showClassicDashboard ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setShowClassicDashboard(false)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white border border-[#E6E4DD] text-xs font-semibold text-slate-800 hover:bg-[#EEEDE8] transition-colors cursor-pointer"
                    >
                      <Icons.ArrowLeft className="h-3.5 w-3.5" />
                      <span>Back to Operational Dashboard</span>
                    </button>
                  </div>
                  <OperationalDashboard
                    bookings={bookings}
                    tours={tours}
                    users={users}
                    wristbands={wristbands}
                    productsCount={globalAddOns.length + globalTransports.length}
                    currentUserProfile={currentUserProfile}
                    pendingDeleteRequests={pendingDeleteRequests}
                    onNavigate={(menuId, opts) => {
                      if (menuId === 'nfc-write') {
                        if (opts?.bookingId) {
                          setBookingAutoWriteId(opts.bookingId);
                        } else {
                          setBookingInitialNfcFilter('not_written');
                          setBookingNfcFilterToken((t) => t + 1);
                        }
                        setActiveMenu('bookings');
                        return;
                      }
                      setActiveMenu(menuId as MenuId);
                    }}
                  />
                </div>
              ) : (
                <RoleHomeWorkspaces
                  effectiveRole={effectiveRole}
                  realRole={realRole}
                  bookings={bookings}
                  tours={tours}
                  users={users}
                  wristbands={wristbands}
                  pendingDeleteRequests={pendingDeleteRequests}
                  currentUserProfile={currentUserProfile}
                  onOpenClassicSummary={() => setActiveMenu('analytics')}
                  onNavigate={(menuId, opts) => {
                    if (menuId === 'plugin-pos' && opts?.bandId) {
                      setPosPreselectedBandId(opts.bandId);
                      setActiveMenu('plugin-pos');
                      return;
                    }
                    if (menuId === 'nfc-write') {
                      if (opts?.bookingId) {
                        setBookingAutoWriteId(opts.bookingId);
                      } else {
                        setBookingInitialNfcFilter('not_written');
                        setBookingNfcFilterToken((t) => t + 1);
                      }
                      setActiveMenu('bookings');
                      return;
                    }
                    setActiveMenu(menuId as MenuId);
                  }}
                />
              )
            )}

          {activeMenu === 'field-addons' && (
            <RoleHomeWorkspaces
              effectiveRole="field"
              realRole={realRole}
              fieldSection="addons"
              bookings={bookings}
              tours={tours}
              users={users}
              wristbands={wristbands}
              pendingDeleteRequests={pendingDeleteRequests}
              currentUserProfile={currentUserProfile}
              onNavigate={(menuId) => {
                setActiveMenu(menuId as MenuId);
              }}
            />
          )}

          {activeMenu === 'dashboard' &&
            (currentUserProfile?.role === 'supplier' || currentUserProfile?.role === 'agent') && (
            <div className="space-y-6 md:space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                    {currentUserProfile?.role === 'supplier' ? 'Supplier Dashboard' : 'Agent Portal'}
                  </h1>
                  <p className="text-sm text-slate-500 mt-0.5">Daily performance & operations briefing across Caspla Bali Group.</p>
                </div>
                <div className="flex sm:justify-end shrink-0">
                  <div className="bg-white px-3 py-1.5 rounded-lg border border-slate-200 flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-emerald-600" />
                    <span className="text-xs font-medium text-slate-600">System Operational</span>
                  </div>
                </div>
              </div>

              <StatsDashboard bookings={bookings} tours={tours} users={users} inquiries={inquiries} role={currentUserProfile?.role} />

              {/* Quick Actions and Profile Preview */}
              {(currentUserProfile?.role === 'supplier' || currentUserProfile?.role === 'agent') && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 sm:p-6">
                    <h3 className="font-bold tracking-tight text-slate-900 mb-4 flex items-center gap-2 text-sm sm:text-base">
                       <Icons.Zap className="h-4 w-4 text-primary" />
                       Quick Actions
                    </h3>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                       {isInstallable && (
                         <div className="col-span-2 md:col-span-3 p-4 rounded-xl border border-brand-border bg-brand-soft flex flex-col md:flex-row items-center gap-4 justify-between">
                           <div className="flex items-center gap-3 w-full md:w-auto">
                             <div className="p-2.5 bg-white rounded-lg border border-brand-border text-primary shrink-0">
                               <Icons.Download className="h-4 w-4" />
                             </div>
                             <div className="text-left py-0.5">
                               <h4 className="font-bold text-xs sm:text-sm text-slate-900">Install Caspla Bali Mobile App</h4>
                               <p className="text-xs text-slate-600 max-w-md mt-0.5">Add the operations app to your home screen for rapid access and alerts.</p>
                             </div>
                           </div>
                           <button
                             onClick={handleInstallApp}
                             className="w-full md:w-auto shrink-0 bg-primary hover:bg-primary-hover text-white text-xs font-semibold px-4 py-2 rounded-lg cursor-pointer transition-colors"
                           >
                             Install Web App
                           </button>
                         </div>
                       )}
                       {currentUserProfile.role === 'supplier' && (
                         <>
                           <button
                             onClick={() => setActiveMenu('tours')}
                             className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-800 flex flex-col items-center justify-center gap-2.5 hover:bg-brand-soft hover:border-brand-border hover:text-primary-hover transition-colors font-semibold text-xs group cursor-pointer"
                           >
                             <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-primary">
                              <Icons.Map className="h-5 w-5" />
                             </div>
                             Add New Tour
                           </button>
                           <button
                             onClick={() => setActiveMenu('bookings')}
                             className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-800 flex flex-col items-center justify-center text-center gap-2.5 hover:bg-brand-soft hover:border-brand-border hover:text-primary-hover transition-colors font-semibold text-xs group cursor-pointer"
                           >
                             <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-brand-amber shrink-0">
                               <Briefcase className="h-5 w-5" />
                             </div>
                             Manage Bookings
                           </button>
                           <button
                             onClick={() => setActiveMenu('company-profile')}
                             className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-800 flex flex-col items-center justify-center text-center gap-2.5 hover:bg-brand-soft hover:border-brand-border hover:text-primary-hover transition-colors font-semibold text-xs group cursor-pointer"
                           >
                             <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-slate-700 shrink-0">
                               <Icons.Settings className="h-5 w-5" />
                             </div>
                             Edit Profile
                           </button>
                         </>
                       )}
                       {currentUserProfile.role === 'agent' && (
                         <>
                           <button
                             onClick={() => navigate('/')}
                             className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-800 flex flex-col items-center justify-center text-center gap-2.5 hover:bg-brand-soft hover:border-brand-border hover:text-primary-hover transition-colors font-semibold text-xs group cursor-pointer"
                           >
                             <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-primary shrink-0">
                               <TrendingUp className="h-5 w-5" />
                             </div>
                             Explore Tours
                           </button>
                           <button
                             onClick={() => setActiveMenu('bookings')}
                             className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-800 flex flex-col items-center justify-center text-center gap-2.5 hover:bg-brand-soft hover:border-brand-border hover:text-primary-hover transition-colors font-semibold text-xs group cursor-pointer"
                           >
                             <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-brand-amber shrink-0">
                               <CalendarIcon className="h-5 w-5" />
                             </div>
                             My Bookings
                           </button>
                           <button
                             onClick={() => setActiveMenu('company-profile')}
                             className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 text-slate-800 flex flex-col items-center justify-center text-center gap-2.5 hover:bg-brand-soft hover:border-brand-border hover:text-primary-hover transition-colors font-semibold text-xs group cursor-pointer"
                           >
                             <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-slate-700 shrink-0">
                               <Icons.User className="h-5 w-5" />
                             </div>
                             Edit Profile
                           </button>
                         </>
                       )}
                    </div>
                  </div>

                  <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 flex flex-col justify-between">
                    <div>
                      <h3 className="font-bold tracking-tight text-slate-900 mb-4 flex items-center gap-2 text-sm sm:text-base">
                        <Icons.UserCheck className="h-4 w-4 text-primary" />
                        Your Public Profile
                      </h3>
                      <div className="flex items-center gap-3.5 mb-5">
                        <div className="h-12 w-12 rounded-lg border border-slate-200 overflow-hidden bg-slate-100 flex items-center justify-center shrink-0">
                          {currentUserProfile?.photoURL ? (
                            <img
                              src={currentUserProfile.photoURL}
                              className="h-full w-full object-cover"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <Icons.User className="h-6 w-6 text-slate-400" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-slate-900 truncate text-base">
                            {currentUserProfile?.companyName || currentUserProfile?.displayName || 'Loading...'}
                          </p>
                          <p className="text-xs font-semibold text-primary capitalize">
                            {currentUserProfile?.role || 'User'} Account
                          </p>
                        </div>
                      </div>

                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50 rounded-lg border border-slate-200 gap-2">
                          <span className="text-xs font-medium text-slate-500 shrink-0">WhatsApp</span>
                          <span className="text-xs font-semibold text-slate-800 truncate tabular-nums">{currentUserProfile?.phoneNumber || 'Not Set'}</span>
                        </div>
                        <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50 rounded-lg border border-slate-200 gap-2">
                          <span className="text-xs font-medium text-slate-500 shrink-0">Public Email</span>
                          <span className="text-xs font-semibold text-slate-800 truncate min-w-0 max-w-[160px] sm:max-w-none">{currentUserProfile?.publicEmail || currentUserProfile?.email || 'Not Set'}</span>
                        </div>
                      </div>
                    </div>

                    <button
                      onClick={() => setActiveMenu('company-profile')}
                      className="mt-5 w-full py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      Complete Profile <Icons.ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 md:gap-8">
                 <div className="lg:col-span-2 space-y-6 md:space-y-8">
                    {/* Scheduled Tours Section */}
                    <div className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-6 md:p-8 shadow-xs overflow-hidden min-w-0">
                       <div className="flex items-center justify-between mb-6 md:mb-8">
                         <div>
                            <h3 className="font-black tracking-tight text-gray-900 text-sm sm:text-base md:text-lg">Scheduled Tours</h3>
                            <p className="text-xs font-bold text-gray-400">Scheduled for today and tomorrow</p>
                         </div>
                         <CalendarIcon className="h-5 w-5 text-gray-400 shrink-0" />
                       </div>
                       
                       <div className="space-y-3 sm:space-y-4">
                          {(() => {
                             const today = format(new Date(), 'yyyy-MM-dd');
                             const tom = format(addDays(new Date(), 1), 'yyyy-MM-dd');
                             
                             const scheduledBookings = bookings.filter(b => b.date === today || b.date === tom);
                             
                             if (scheduledBookings.length === 0) {
                                 return <p className="text-sm text-gray-400 text-center py-8">No tours scheduled for today or tomorrow.</p>
                             }

                             return scheduledBookings.map((booking, idx) => (
                                <div key={idx} className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 sm:p-4 bg-gray-50 rounded-xl border border-gray-100 group hover:border-primary transition-all gap-3 overflow-hidden min-w-0">
                                   <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                                      <div className={cn(
                                         "h-10 w-10 rounded-[10px] flex items-center justify-center font-black text-xs shrink-0",
                                         booking.date === today ? "bg-orange-100 text-orange-700" : "bg-blue-100 text-blue-700"
                                      )}>
                                         {booking.date === today ? 'TODAY' : 'TOM'}
                                      </div>
                                      <div className="min-w-0">
                                         <p className="font-bold text-gray-900 text-sm group-hover:text-primary transition-colors truncate">{booking.tourTitle || 'Tour'}</p>
                                         <p className="text-xs text-gray-400 font-bold truncate">{booking.customerData?.fullName || 'Guest'} • {(booking.participants?.adults || 0) + (booking.participants?.children || 0)} Pax</p>
                                      </div>
                                   </div>
                                   <div className="text-left sm:text-right shrink-0">
                                      <p className="font-black text-gray-900 text-sm leading-none sm:leading-normal">{booking.timeSlot || booking.time || 'TBA'}</p>
                                      <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-0.5 sm:mt-1">{booking.status}</p>
                                   </div>
                                </div>
                             ));
                          })()}
                       </div>
                    </div>

                    <div className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-6 md:p-8 shadow-xs h-96 overflow-hidden min-w-0 flex flex-col justify-between">
                       <div className="flex items-center justify-between mb-4">
                         <h3 className="font-black tracking-tight text-gray-900 text-sm sm:text-base md:text-lg">Revenue Analytics</h3>
                         <TrendingUp className="h-5 w-5 text-gray-400 shrink-0" />
                       </div>
                       <div className="flex items-end justify-between h-56 gap-1 sm:gap-1.5 md:gap-2 min-w-0">
                          {[40, 70, 45, 90, 65, 80, 50, 60, 85, 45, 75, 95].map((h, i) => (
                            <div key={i} className="flex-1 bg-orange-100 rounded-t-sm hover:bg-primary transition-colors cursor-pointer group relative" style={{ height: `${h}%` }}>
                               <div className="absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-900 text-white text-[8px] px-1.5 py-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-10">
                                  ${h}k
                               </div>
                            </div>
                          ))}
                       </div>
                       <div className="flex justify-between mt-4 text-[10px] font-black text-gray-400 px-1 border-t border-gray-50 pt-3">
                          <span>Jan</span>
                          <span>Jun</span>
                          <span>Dec</span>
                       </div>
                    </div>
                 </div>
                 <div className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-6 md:p-8 shadow-xs flex flex-col justify-between overflow-hidden min-w-0">
                    <div>
                      <h3 className="font-black tracking-tight text-gray-900 mb-4 sm:mb-6 text-sm sm:text-base md:text-lg">Popular Tours</h3>
                      <div className="space-y-4 md:space-y-6">
                         {tours.slice(0, 3).map((tour, i) => (
                           <div key={i} className="flex items-center gap-3 sm:gap-4 p-1 rounded-xl transition-all min-w-0">
                              <img src={tour.gallery[0] || ''} className="h-10 w-10 sm:h-12 sm:w-12 rounded-[10px] object-cover shrink-0" />
                              <div className="flex-1 min-w-0">
                                <p className="font-bold text-xs sm:text-sm text-gray-900 truncate" title={tour.title}>{tour.title}</p>
                                <p className="text-[10px] font-bold text-primary leading-none mt-1">34 Bookings</p>
                              </div>
                           </div>
                         ))}
                      </div>
                    </div>
                    <button 
                      onClick={() => setActiveMenu('schedule')}
                      className="w-full mt-6 md:mt-8 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer shrink-0"
                    >
                      <CalendarIcon className="h-3.5 w-3.5" /> View Schedule Calendar
                    </button>
                 </div>
              </div>
            </div>
          )}

          {/* Tour & Products Unified View handled below */}

          {/* System Overview (Executive System Dashboard vs Performance Charts) */}
          {activeMenu === 'analytics' && (
            <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <OperationalDashboard
                bookings={bookings}
                tours={tours}
                users={users}
                wristbands={wristbands}
                productsCount={globalAddOns.length + globalTransports.length}
                currentUserProfile={currentUserProfile}
                pendingDeleteRequests={pendingDeleteRequests}
                onNavigate={(menuId, opts) => {
                  if (menuId === 'nfc-write') {
                    if (opts?.bookingId) {
                      setBookingAutoWriteId(opts.bookingId);
                    } else {
                      setBookingInitialNfcFilter('not_written');
                      setBookingNfcFilterToken((t) => t + 1);
                    }
                    setActiveMenu('bookings');
                    return;
                  }
                  setActiveMenu(menuId as MenuId);
                }}
              />
            </div>
          )}

          {activeMenu === 'google-analytics' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <AnalyticsManager bookings={bookings} tours={tours} />
              <GoogleAnalytics />
            </div>
          )}
          {['categories', 'tour-types', 'locations', 'labels'].includes(activeMenu) && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <MetaManager 
                 type={activeMenu as 'categories' | 'tour-types' | 'locations' | 'labels'}
                 items={
                   activeMenu === 'categories' ? categories : 
                   activeMenu === 'tour-types' ? tourTypes : 
                   activeMenu === 'labels' ? labels :
                   locations
                 }
                 currentUserProfile={currentUserProfile}
                 onRequestDelete={setPendingDeleteTarget}
               />
            </div>
          )}
          {activeMenu === 'addons' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <AddOnManager
                  items={globalAddOns}
                  currentUserProfile={currentUserProfile}
                  onRequestDelete={setPendingDeleteTarget}
                />
             </div>
          )}
          {activeMenu === 'transports' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <TransportOptionManager
                  items={globalTransports}
                  currentUserProfile={currentUserProfile}
                  onRequestDelete={setPendingDeleteTarget}
                />
             </div>
          )}
          {activeMenu === 'bookings' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <BookingManagementPanel
                setGlobalSelectedBooking={setGlobalSelectedBooking}
                setOriginalBooking={setOriginalBooking}
                setIsBookingDetailOpen={setIsBookingDetailOpen}
                setIsEditingTrip={setIsEditingTrip}
                setBookingDetailFocusField={setBookingDetailFocusField}
                setAssignBooking={setAssignBooking}
                setIsAssignOpen={setIsAssignOpen}
                handlePrintManifest={handlePrintManifest}
                updateBookingStatus={updateBookingStatus}
                handleDeleteBooking={handleDeleteBooking}
                allGuides={allGuides}
                currentUserProfile={currentUserProfile}
                effectiveRole={effectiveRole}
                bookings={bookings}
                wristbands={wristbands}
                tours={tours}
                commSettings={commSettings}
              />
            </div>
          )}
          {activeMenu === 'import-bookings' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <ImportBooking 
                onSuccess={() => setActiveMenu('bookings')}
                commSettings={commSettings}
              />
            </div>
          )}
          {activeMenu === 'inquiries' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <InquiryManager />
            </div>
          )}
          {activeMenu === 'tickets' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <TicketManager />
            </div>
          )}
          {activeMenu === 'live-inventory' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <LiveInventoryManager />
            </div>
          )}
          {activeMenu === 'guides' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <GuideManager />
            </div>
          )}
          {activeMenu === 'schedule' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <BookingManagementPanel
                setGlobalSelectedBooking={setGlobalSelectedBooking}
                setOriginalBooking={setOriginalBooking}
                setIsBookingDetailOpen={setIsBookingDetailOpen}
                setIsEditingTrip={setIsEditingTrip}
                setBookingDetailFocusField={setBookingDetailFocusField}
                setAssignBooking={setAssignBooking}
                setIsAssignOpen={setIsAssignOpen}
                handlePrintManifest={handlePrintManifest}
                updateBookingStatus={updateBookingStatus}
                handleDeleteBooking={handleDeleteBooking}
                allGuides={allGuides}
                currentUserProfile={currentUserProfile}
                effectiveRole={effectiveRole}
                bookings={bookings}
                wristbands={wristbands}
                initialView="calendar"
                tours={tours}
                commSettings={commSettings}
              />
            </div>
          )}
          {activeMenu === 'reports' && (
            <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <BookingReports
                 currentUserProfile={currentUserProfile}
                 bookingsProp={bookings}
                 wristbandsProp={wristbands}
               />
            </div>
          )}
          {activeMenu === 'payouts' && (
            <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <PayoutManager
                 currentUserProfile={currentUserProfile}
                 bookingsProp={bookings}
                 wristbandsProp={wristbands}
               />
            </div>
          )}
          {activeMenu === 'coupons' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <CouponManager
                  items={coupons}
                  currentUserProfile={currentUserProfile}
                  onRequestDelete={setPendingDeleteTarget}
                />
             </div>
          )}
          {activeMenu === 'pages' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <PageManager
                  currentUserProfile={currentUserProfile}
                  onRequestDelete={setPendingDeleteTarget}
                />
             </div>
          )}
          {activeMenu === 'blog' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <BlogManager />
            </div>
          )}
          {activeMenu === 'ai-hub' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <AIHubManager />
            </div>
          )}
          {(['users', 'users-admins', 'users-suppliers', 'users-agents'] as MenuId[]).includes(activeMenu) && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <UserManager 
                 users={users} 
                 setUsers={setUsers} 
                 onDeleteUser={handleDeleteUser} 
                 allTours={tours}
                 resetForm={resetForm}
                 setFormData={setFormData}
                 formData={formData}
                 setActiveMenu={setActiveMenu}
                 currentUserProfile={currentUserProfile}
                 roleFilter={
                   activeMenu === 'users-admins' ? 'admin' :
                   activeMenu === 'users-suppliers' ? 'supplier' :
                   activeMenu === 'users-agents' ? 'agent' :
                   undefined
                 }
               />
            </div>
          )}
          {activeMenu === 'users-customers' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
               <CustomerDatabaseView
                 bookings={bookings}
                 users={users}
                 wristbands={wristbands}
                 activeBookingsOnly={effectiveRole === 'reservation'}
                 onOpenBooking={(booking) => {
                   setGlobalSelectedBooking(booking);
                   setOriginalBooking(booking);
                   setIsBookingDetailOpen(true);
                 }}
               />
            </div>
          )}
          {activeMenu === 'access-roles' && (
            <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <RbacRoleManager
                users={users}
                currentUserProfile={currentUserProfile}
                onOpenUserDirectory={() => setActiveMenu('users-admins')}
                onRbacMatrixUpdated={() => setRbacVersion((v) => v + 1)}
              />
            </div>
          )}
          {activeMenu === 'system-logs' && canReadSystemLogs && (
            <SystemLogsView currentUserProfile={currentUserProfile} />
          )}
          {activeMenu === 'urgency-points' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <UrgencyPointManager
                  items={urgencyPoints}
                  currentUserProfile={currentUserProfile}
                  onRequestDelete={setPendingDeleteTarget}
                />
             </div>
          )}
          {activeMenu === 'reviews' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <ReviewManager
                tours={tours}
                currentUserProfile={currentUserProfile}
                onRequestDelete={setPendingDeleteTarget}
              />
            </div>
          )}
          {activeMenu === 'communication' && (
            <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
              <CommunicationManager />
            </div>
          )}
          {activeMenu === 'payment-settings' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <PaymentManager />
             </div>
          )}
          {activeMenu === 'company-profile' && currentUserProfile && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <CompanyProfile userData={currentUserProfile} />
             </div>
          )}
          {[
            'general-settings',
            'ota-settings',
            'payment-settings',
            'communication',
            'users-admins',
            'access-roles',
            'system-logs',
            'backup',
            'blog',
            'plugin-marketplace',
          ].includes(activeMenu) && (
            <div className="mb-5 flex flex-wrap items-center gap-1.5 bg-white border border-[#EBE9E2] rounded-2xl p-1.5">
              {[
                { id: 'general-settings' as MenuId, label: 'General & Currency' },
                { id: 'ota-settings' as MenuId, label: 'OTA Channels' },
                { id: 'payment-settings' as MenuId, label: 'Payments' },
                { id: 'communication' as MenuId, label: 'Email & WhatsApp' },
                { id: 'users-admins' as MenuId, label: 'Team & Users' },
                { id: 'access-roles' as MenuId, label: 'Access Roles (RBAC)' },
                { id: 'system-logs' as MenuId, label: 'Audit & Approvals' },
                { id: 'blog' as MenuId, label: 'Website & CMS' },
                { id: 'backup' as MenuId, label: 'Backup & Reset', superadminOnly: true },
              ]
                .filter((tab) => {
                  if (tab.superadminOnly && effectiveRole !== 'boss') return false;
                  const isPreview = Boolean(viewAsRole && viewAsRole !== realRole);
                  return canAccessMenu(
                    tab.id,
                    isPreview ? effectiveRole : currentUserProfile,
                    isPreview ? undefined : currentUserProfile?.email
                  );
                })
                .map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveMenu(tab.id)}
                    className={cn(
                      'px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer',
                      activeMenu === tab.id
                        ? 'bg-[#0F766E] text-white'
                        : 'text-slate-600 hover:bg-[#F3F2EE] hover:text-slate-900'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
            </div>
          )}
          {activeMenu === 'general-settings' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <GeneralSettings />
             </div>
          )}
          {activeMenu === 'ota-settings' && (
             <div className="max-w-4xl pb-20 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <OtaChannelsSettingsCard />
             </div>
          )}
          {activeMenu === 'backup' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <DatabaseBackupResetManager currentUserProfile={currentUserProfile} />
             </div>
          )}
          {activeMenu === 'popups-manager' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <PopupManager />
             </div>
          )}
          {activeMenu === 'timeslots' && (
             <div className="space-y-8 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
                <BookingTimeManager />
             </div>
          )}
          {/* Enterprise Plugin Workspaces */}
          {(activeMenu === 'plugin-marketplace' || activeMenu === 'enterprise-plugins') && (
            <PluginMarketplace
              bookings={bookings}
              tours={tours}
              onNavigate={(menuId) => setActiveMenu(menuId as MenuId)}
            />
          )}
          {(activeMenu === 'plugin-accounting' || isAccountingSectionId(activeMenu)) && (
            <EnterpriseAccountingHub
              activeSection={isAccountingSectionId(activeMenu) ? activeMenu : 'acc-dashboard'}
              bookings={bookings}
              wristbands={wristbands}
              effectiveRole={effectiveRole}
              currentUserProfile={currentUserProfile}
              onNavigateSection={(sec) => setActiveMenu(sec)}
              onRequestDelete={setPendingDeleteTarget}
            />
          )}
          {(() => {
            const resolvedCategoryKey = resolveCategoryMenuKey(activeMenu);
            if (!resolvedCategoryKey) return null;
            return (
              <CategoryModuleHub
                categoryKey={resolvedCategoryKey}
                bookings={bookings}
                wristbands={wristbands}
                tours={tours}
                effectiveRole={effectiveRole}
                currentUserProfile={currentUserProfile}
                onNavigateMenu={(targetId) => setActiveMenu(targetId as MenuId)}
              />
            );
          })()}
          {activeMenu === 'restaurant-fnb' && (
            <RestaurantFnbHub
              wristbands={wristbands}
              canDirectDelete={canDirectDelete(
                effectiveRole,
                viewAsRole && viewAsRole !== realRole ? undefined : currentUserProfile?.email
              )}
            />
          )}
          {activeMenu === 'fixed-assets' && (
            <FixedAssetsDepreciation
              canDirectDelete={canDirectDelete(
                effectiveRole,
                viewAsRole && viewAsRole !== realRole ? undefined : currentUserProfile?.email
              )}
              onRequestDelete={setPendingDeleteTarget}
            />
          )}
          {activeMenu === 'plugin-crm' && (
            <CRMPlugin bookings={bookings} tours={tours} inquiries={inquiries} />
          )}
          {activeMenu === 'plugin-kiosk' && (
            <KioskPlugin bookings={bookings} tours={tours} />
          )}
          {activeMenu === 'nfc-station' && (
            <RedeemTopUpStation
              bookings={bookings}
              wristbands={wristbands}
              effectiveRole={effectiveRole}
              onNavigateToWrite={(bookingId, uid) => {
                if (uid) setNfcTargetPhysicalBandId(uid);
                if (bookingId) setBookingAutoWriteId(bookingId);
                setExpandedMenu('operations');
                setActiveMenu('bookings');
              }}
            />
          )}
          {activeMenu === 'nfc-write' && (
            <NfcWriteView
              bookings={bookings}
              wristbands={wristbands}
              effectiveRole={effectiveRole}
              initialBookingId={nfcTargetBookingId || undefined}
              initialSlotIndex={nfcTargetSlotIndex}
              initialPhysicalBandId={nfcTargetPhysicalBandId || undefined}
              onWriteRecorded={() => setNfcTargetPhysicalBandId('')}
              onNavigateToRead={
                effectiveRole === 'reservation'
                  ? undefined
                  : (bookingId, uid) => {
                      if (bookingId) setNfcTargetBookingId(bookingId);
                      if (uid) setNfcTargetUid(uid);
                      setExpandedMenu('nfc-hub');
                      setActiveMenu('nfc-read');
                    }
              }
            />
          )}
          {activeMenu === 'nfc-read' && (
            <NfcReadView
              bookings={bookings}
              wristbands={wristbands}
              effectiveRole={effectiveRole}
              initialBookingId={nfcTargetBookingId || undefined}
              initialUid={nfcTargetUid || undefined}
              initialSlotIndex={nfcTargetSlotIndex}
              onNavigateToWrite={(bookingId, uid) => {
                if (uid) setNfcTargetPhysicalBandId(uid);
                if (bookingId) {
                  setBookingAutoWriteId(bookingId);
                } else {
                  setBookingInitialNfcFilter('not_written');
                  setBookingNfcFilterToken((t) => t + 1);
                }
                setExpandedMenu('operations');
                setActiveMenu('bookings');
              }}
              onOpenScanActivity={() => {
                setExpandedMenu('nfc-hub');
                setActiveMenu('nfc-activity');
              }}
            />
          )}
          {activeMenu === 'nfc-activity' && (
            <NfcScanActivityView
              onOpenBandInReader={(bandBookingIdOrUid) => {
                const suffixMatch = bandBookingIdOrUid.match(/^(.*)-(A\d+|C\d+)$/i);
                if (suffixMatch) {
                  setNfcTargetBookingId(suffixMatch[1]);
                  setNfcTargetUid(bandBookingIdOrUid);
                } else {
                  setNfcTargetBookingId('');
                  setNfcTargetUid(bandBookingIdOrUid);
                }
                setExpandedMenu('nfc-hub');
                setActiveMenu('nfc-read');
              }}
            />
          )}
          {activeMenu === 'nfc-bands' && (
            <NfcBandInventoryView
              bookings={bookings}
              wristbands={wristbands}
              currentUserProfile={currentUserProfile}
              effectiveRole={effectiveRole}
              openAddModalToken={openAddBandModalToken}
              onRequestDelete={setPendingDeleteTarget}
              onAssignBandToWrite={(bandId, bookingId) => {
                setNfcTargetPhysicalBandId(bandId);
                if (bookingId) {
                  setBookingAutoWriteId(bookingId);
                } else {
                  setBookingInitialNfcFilter('not_written');
                  setBookingNfcFilterToken((t) => t + 1);
                }
                setExpandedMenu('operations');
                setActiveMenu('bookings');
              }}
              onOpenBandInReader={
                effectiveRole === 'reservation'
                  ? undefined
                  : (bandBookingIdOrUid) => {
                      const suffixMatch = bandBookingIdOrUid.match(/^(.*)-(A\d+|C\d+)$/i);
                      if (suffixMatch) {
                        setNfcTargetBookingId(suffixMatch[1]);
                        setNfcTargetUid(bandBookingIdOrUid);
                      } else {
                        setNfcTargetBookingId('');
                        setNfcTargetUid(bandBookingIdOrUid);
                      }
                      setExpandedMenu('nfc-hub');
                      setActiveMenu('nfc-read');
                    }
              }
            />
          )}
          {activeMenu === 'plugin-rfid' && (
            <RFIDPlugin bookings={bookings} />
          )}
          {activeMenu === 'plugin-pos' && (
            <RoleScopedPOS
              effectiveRole={effectiveRole}
              wristbands={wristbands}
              currentUserProfile={currentUserProfile}
            />
          )}
          {activeMenu === 'plugin-ota' && (
            <OTAPlugin bookings={bookings} tours={tours} />
          )}
          {(activeMenu === 'all-tours' ||
            activeMenu === 'tours' ||
            activeMenu === 'inventory-manager' ||
            activeMenu === 'inventory-activities' ||
            activeMenu === 'inventory-meals' ||
            activeMenu === 'inventory-rentals' ||
            activeMenu === 'inventory-merchandise') && (
            <InventoryManager
              currentUserProfile={currentUserProfile}
              onRequestDelete={setPendingDeleteTarget}
              autoCreateNew={activeMenu === 'tours'}
              tourSupplierFilter={tourSupplierFilter}
              onClearSupplierFilter={() => setTourSupplierFilter(null)}
              categories={categories}
              locations={locations}
              tourTypes={tourTypes}
              labels={labels}
              globalAddOns={globalAddOns}
              globalTransports={globalTransports}
              suppliers={users.filter((u) => u.role === 'supplier')}
              initialTab={
                activeMenu === 'inventory-meals'
                  ? 'meals'
                  : activeMenu === 'inventory-rentals'
                  ? 'rentals'
                  : activeMenu === 'inventory-merchandise'
                  ? 'merchandise'
                  : activeMenu === 'inventory-activities'
                  ? 'activities'
                  : 'tours'
              }
            />
          )}

      {/* Unified Agent Management Hub (Directory, Payout Details & Settlements) */}
      {activeMenu === 'agents' && (
        <AgentManagementHub
          bookings={bookings}
          users={users}
          effectiveRole={effectiveRole}
          currentUserProfile={currentUserProfile}
        />
      )}

      {/* Supplier Management */}
      {activeMenu === 'suppliers' && (
        <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4">
          {selectedPartner ? (
            <div className="space-y-8">
              <button 
                onClick={() => setSelectedPartner(null)}
                className="flex items-center gap-2 text-xs font-black text-gray-400 uppercase tracking-widest hover:text-primary transition-all"
              >
                <Icons.ArrowLeft className="h-4 w-4" /> Back to Listing
              </button>

              <div className="bg-white rounded-[10px] border border-gray-100 p-10 shadow-sm relative overflow-hidden">
                <div className="absolute top-0 right-0 p-10 opacity-[0.03]">
                  <Icons.Users className="h-40 w-40" />
                </div>
                
                <div className="relative flex flex-col md:flex-row md:items-center gap-8 border-b border-gray-100 pb-10 mb-10">
                  <img src={selectedPartner.photoURL} className="h-24 w-24 rounded-[10px] border-4 border-gray-50 shadow-sm" referrerPolicy="no-referrer" />
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-2">
                       <h3 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">{selectedPartner.displayName}</h3>
                       <span className={cn(
                         "px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest",
                         selectedPartner.role === 'supplier' ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"
                       )}>
                         {selectedPartner.role}
                       </span>
                    </div>
                    <p className="text-gray-500 font-medium tracking-tight">Joined {selectedPartner.createdAt?.toDate ? format(selectedPartner.createdAt.toDate(), 'MMMM d, yyyy') : 'Unknown'}</p>
                    <div className="flex flex-wrap gap-6 mt-6">
                      <div className="flex items-center gap-3 bg-gray-50 px-4 py-2 rounded-xl">
                        <Icons.Mail className="h-4 w-4 text-primary" />
                        <span className="text-xs font-black text-gray-700 tracking-tight">{selectedPartner.email}</span>
                      </div>
                      <div className="flex items-center gap-3 bg-gray-50 px-4 py-2 rounded-xl">
                        <Icons.Phone className="h-4 w-4 text-primary" />
                        <span className="text-xs font-black text-gray-700 tracking-tight">{selectedPartner.phoneNumber || 'No Whatsapp'}</span>
                      </div>
                      <div className="flex items-center gap-3 bg-gray-50 px-4 py-2 rounded-xl">
                        <Icons.Briefcase className="h-4 w-4 text-primary" />
                        <span className="text-xs font-black text-gray-700 tracking-tight">{selectedPartner.companyName || 'No Company Name'}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <button 
                      onClick={() => setSelectedPartner({...selectedPartner, _isEditing: !(selectedPartner as any)._isEditing} as any)}
                      className={cn(
                        "px-6 py-3 rounded-[10px] text-[10px] font-black uppercase tracking-widest transition-all shadow-sm",
                        (selectedPartner as any)._isEditing ? "bg-primary text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                      )}
                    >
                      {(selectedPartner as any)._isEditing ? 'View Stats' : 'Edit Company Details'}
                    </button>
                  </div>
                </div>

                <div className="grid lg:grid-cols-12 gap-10">
                  <div className="lg:col-span-8 space-y-10">
                    {(selectedPartner as any)._isEditing ? (
                       <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-4">
                          <CompanyProfile userData={selectedPartner} isAdminEdit={true} />
                       </div>
                    ) : (
                       <div className="relative grid md:grid-cols-2 gap-10">
                        <div className="space-y-10">
                           {selectedPartner.role === 'supplier' ? (
                             <div className="space-y-6">
                                <h4 className="text-lg font-black text-gray-900 tracking-tight flex items-center gap-2">
                                  <Icons.Map className="h-5 w-5 text-primary" /> Owned Tours ({tours.filter(t => t.supplierId === selectedPartner.uid).length})
                                </h4>
                                <div className="space-y-3">
                                   {tours.filter(t => t.supplierId === selectedPartner.uid).slice(0, 5).map(tour => (
                                     <div key={tour.id} className="p-4 bg-gray-50 rounded-[10px] border border-gray-100 flex items-center justify-between hover:border-primary transition-all group">
                                        <div className="flex items-center gap-3">
                                           <img src={tour.gallery[0] || ''} className="h-10 w-10 rounded-[10px] object-cover shadow-sm" />
                                           <div>
                                              <p className="text-sm font-black text-gray-900 group-hover:text-primary transition-colors">{tour.title}</p>
                                              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{tour.location}</p>
                                           </div>
                                        </div>
                                        <Icons.ArrowRight className="h-4 w-4 text-gray-300" />
                                     </div>
                                   ))}
                                </div>
                             </div>
                           ) : (
                             <div className="space-y-6">
                                <h4 className="text-lg font-black text-gray-900 tracking-tight flex items-center gap-2">
                                  <Icons.Briefcase className="h-5 w-5 text-primary" /> Agent Bookings ({bookings.filter(b => b.userId === selectedPartner.uid).length})
                                </h4>
                                <div className="space-y-3">
                                   {bookings.filter(b => b.userId === selectedPartner.uid).slice(0, 5).map(booking => (
                                     <div key={booking.id} className="p-4 bg-gray-50 rounded-[10px] border border-gray-100 flex items-center justify-between hover:border-primary transition-all group">
                                        <div>
                                           <p className="text-sm font-black text-gray-900 group-hover:text-primary transition-colors">{booking.tourTitle}</p>
                                           <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{booking.date} • {booking.participants.adults} Pax</p>
                                        </div>
                                        <span className="text-[10px] font-black uppercase text-primary bg-orange-50 px-2 py-0.5 rounded-md">{booking.status}</span>
                                     </div>
                                   ))}
                                </div>
                             </div>
                           )}

                           <div className="space-y-6">
                              <h4 className="text-lg font-black text-gray-900 tracking-tight flex items-center gap-2">
                                <Icons.BarChart3 className="h-5 w-5 text-primary" /> Performance metrics
                              </h4>
                              <div className="grid grid-cols-2 gap-4">
                                <div className="p-6 bg-orange-50 rounded-[10px] border border-orange-100">
                                   <p className="text-xs font-bold text-primary uppercase tracking-widest mb-1">Total Value</p>
                                   <p className="text-2xl font-black text-orange-900">
                                     {formatPrice(bookings.filter(b => (selectedPartner.role === 'supplier' ? b.supplierId : b.userId) === selectedPartner.uid && b.status === 'confirmed').reduce((acc, b) => acc + b.totalAmount, 0))}
                                   </p>
                                </div>
                                <div className="p-6 bg-blue-50 rounded-[10px] border border-blue-100">
                                   <p className="text-xs font-bold text-blue-600 uppercase tracking-widest mb-1">Share Value</p>
                                   <p className="text-2xl font-black text-blue-900">
                                     {selectedPartner.role === 'supplier' 
                                       ? formatPrice(bookings.filter(b => b.supplierId === selectedPartner.uid && b.status === 'confirmed').reduce((acc, b) => acc + (b.supplierEarnings || 0), 0))
                                       : formatPrice(bookings.filter(b => b.userId === selectedPartner.uid && b.status === 'confirmed').reduce((acc, b) => acc + (b.agentDiscount || 0), 0))}
                                   </p>
                                </div>
                              </div>
                           </div>
                        </div>

                        <div className="p-8 bg-gray-50 rounded-[10px] border border-gray-100">
                           <div className="flex items-center gap-3 mb-6 text-gray-900">
                              <Icons.Lock className="h-4 w-4" />
                              <h5 className="font-black text-sm uppercase tracking-widest">Financial Setup</h5>
                           </div>
                           <div className="space-y-6">
                              <div className="flex items-center justify-between p-4 bg-white rounded-[10px] border border-gray-100">
                                 <span className="text-sm font-medium text-gray-500">{selectedPartner.role === 'supplier' ? 'Commission Rate' : 'Discount Rate'}</span>
                                 <span className="text-lg font-black text-gray-900">{selectedPartner.role === 'supplier' ? selectedPartner.commissionRate : selectedPartner.discountRate}%</span>
                              </div>
                              <button 
                                onClick={() => setActiveMenu('users')}
                                className="w-full py-4 bg-white border border-gray-200 rounded-2xl text-xs font-black uppercase tracking-widest hover:border-primary transition-all text-gray-600 shadow-sm"
                              >
                                Update Financial Terms
                              </button>
                           </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-4 space-y-6">
                    <div className="bg-gray-50 rounded-[10px] p-8 border border-gray-100">
                      <h4 className="text-xs font-black text-gray-900 uppercase tracking-widest mb-6">Partner Info</h4>
                      <div className="space-y-4">
                        <div className="p-4 bg-white rounded-2xl border border-gray-100">
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Company</p>
                          <p className="text-sm font-bold text-gray-900">{selectedPartner.companyName || 'N/A'}</p>
                        </div>
                        <div className="p-4 bg-white rounded-2xl border border-gray-100">
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Public Email</p>
                          <p className="text-sm font-bold text-gray-900">{selectedPartner.publicEmail || selectedPartner.email}</p>
                        </div>
                        <div className="p-4 bg-white rounded-2xl border border-gray-100">
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">WhatsApp</p>
                          <p className="text-sm font-bold text-gray-900">{selectedPartner.phoneNumber || 'N/A'}</p>
                        </div>
                      </div>
                      
                      {! (selectedPartner as any)._isEditing && (
                        <button 
                          onClick={() => setSelectedPartner({...selectedPartner, _isEditing: true} as any)}
                          className="w-full mt-6 py-4 border-2 border-dashed border-gray-200 rounded-2xl text-[10px] font-black uppercase text-gray-400 hover:border-primary hover:text-primary transition-all"
                        >
                          Quick Edit Profile
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <PartnerListing 
              type={activeMenu === 'suppliers' ? 'supplier' : 'agent'} 
              users={users} 
              onSelect={setSelectedPartner} 
              onDelete={handleDeleteUser}
              resetForm={resetForm}
              setFormData={setFormData}
              formData={formData}
              setActiveMenu={setActiveMenu}
              onViewTours={(u) => {
                setTourSupplierFilter(u.uid);
                setActiveMenu('all-tours');
              }}
              allTours={tours}
            />
          )}
        </div>
      )}

      {/* Other Views Placeholders */}
        {activeMenu === 'payments' && (
           <div className="h-[70vh] flex flex-col items-center justify-center bg-white rounded-[24px] border border-[#EBE9E2] border-dashed motion-safe:animate-in motion-safe:fade-in">
              <div className="h-20 w-20 bg-orange-50 rounded-full flex items-center justify-center mb-6">
                {menuItems.find(m => m.id === activeMenu)?.icon && (
                  (() => {
                    const Icon = menuItems.find(m => m.id === activeMenu)?.icon;
                    return <Icon className="h-10 w-10 text-primary" />;
                  })()
                )}
              </div>
              <h3 className="text-2xl font-black tracking-tight text-gray-900 mb-2">
                {activeMenuItemLabel} Module
              </h3>
              <p className="text-gray-400 font-medium">This professional suite is currently being optimized for your workflow.</p>
           </div>
        )}

        </div>
      </main>

      {/* Global Booking Modals */}
      <AnimatePresence>
        {isAssignOpen && assignBooking && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsAssignOpen(false)}
              className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="relative w-full max-w-md bg-white rounded-3xl shadow-2xl p-8 space-y-6"
            >
              <div className="flex justify-between items-center">
                <h3 className="text-xl font-black text-gray-900">Assign Guide</h3>
                <button onClick={() => setIsAssignOpen(false)} className="text-gray-400 hover:text-gray-900">
                  <Icons.X className="h-6 w-6" />
                </button>
              </div>
              
              <p className="text-sm text-gray-500 font-medium">Select a guide to send the tour details via WhatsApp.</p>

              <div className="relative">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={guideAssignSearch}
                  onChange={(e) => setGuideAssignSearch(e.target.value)}
                  placeholder="Search existing guide by name or WhatsApp..."
                  className="w-full pl-9 pr-8 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-primary outline-none transition-colors"
                />
                {guideAssignSearch && (
                  <button
                    type="button"
                    onClick={() => setGuideAssignSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="space-y-3 max-h-[400px] overflow-y-auto pr-2 scrollbar-hide">
                {(() => {
                  const q = guideAssignSearch.trim().toLowerCase();
                  const matchedGuides = !q
                    ? allGuides
                    : allGuides.filter(
                        (g) =>
                          (g.name || '').toLowerCase().includes(q) ||
                          (g.whatsapp || '').toLowerCase().includes(q)
                      );
                  if (matchedGuides.length === 0) {
                    return (
                      <p className="text-center py-10 text-xs font-bold text-gray-400 uppercase tracking-widest">
                        {q ? 'No guides match your search.' : 'No active guides found.'}
                      </p>
                    );
                  }
                  return matchedGuides.map(guide => {
                    const isAlreadyBooked = bookings.some(b => 
                      b.assignedGuideId === guide.id && 
                      b.date === assignBooking.date && 
                      b.id !== assignBooking.id &&
                      b.status !== 'cancelled'
                    );

                    return (
                      <button 
                        key={guide.id}
                        disabled={isAlreadyBooked || loadingStates.assigningGuide}
                        onClick={() => handleAssignToGuide(assignBooking, guide)}
                        className={cn(
                          "w-full p-4 rounded-2xl border transition-all text-left group flex items-center justify-between",
                          (isAlreadyBooked || loadingStates.assigningGuide)
                            ? "bg-gray-50 border-gray-100 opacity-60 cursor-not-allowed" 
                            : "border-gray-100 hover:border-orange-500 hover:bg-orange-50"
                        )}
                      >
                        <div className="flex items-center gap-3">
                          <div className={cn(
                            "h-10 w-10 rounded-full flex items-center justify-center font-black transition-all",
                            (isAlreadyBooked || loadingStates.assigningGuide)
                              ? "bg-gray-200 text-gray-400" 
                              : "bg-orange-50 text-primary group-hover:bg-primary group-hover:text-white"
                          )}>
                            {loadingStates.assigningGuide ? <Icons.Loader2 className="h-4 w-4 animate-spin" /> : guide.name.charAt(0)}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                               <p className={cn("font-black", isAlreadyBooked ? "text-gray-400" : "text-gray-900 group-hover:text-orange-700")}>{guide.name}</p>
                               {isAlreadyBooked && (
                                 <span className="text-[9px] font-black bg-red-100 text-red-600 px-1.5 py-0.5 rounded-md uppercase tracking-tighter">Unavailable Today</span>
                               )}
                            </div>
                            <p className="text-[10px] font-bold text-gray-400">+{guide.whatsapp}</p>
                          </div>
                        </div>
                        {!isAlreadyBooked && <Icons.ArrowRight className="h-4 w-4 text-orange-200 opacity-0 group-hover:opacity-100 group-hover:translate-x-1 transition-all" />}
                        {isAlreadyBooked && <Icons.Ban className="h-4 w-4 text-gray-300" />}
                      </button>
                    );
                  });
                })()}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <BookingDetailModal 
        isOpen={isBookingDetailOpen}
        onClose={() => { setIsBookingDetailOpen(false); setIsEditingTrip(false); setBookingDetailFocusField(null); }}
        booking={globalSelectedBooking}
        setBooking={setGlobalSelectedBooking}
        originalBooking={originalBooking}
        isEditingTrip={isEditingTrip}
        setIsEditingTrip={setIsEditingTrip}
        focusField={bookingDetailFocusField}
        onClearFocusField={() => setBookingDetailFocusField(null)}
        tours={tours}
        bookings={bookings}
        wristbands={wristbands}
        newNote={newNote}
        setNewNote={setNewNote}
        handleAddInternalNote={handleAddInternalNote}
        handleSaveBookingChange={handleSaveBookingChange}
        handlePrintManifest={handlePrintManifest}
        handleDeleteBooking={handleDeleteBooking}
        sendBookingEmail={sendBookingEmail}
        formatPrice={formatPrice}
        userRole={currentUserProfile?.role}
        effectiveRole={effectiveRole}
        loadingStates={loadingStates}
        updateBookingStatus={updateBookingStatus}
        onAssignGuide={(b) => { setAssignBooking(b); setIsAssignOpen(true); }}
      />

      <DeleteRequestModal
        target={pendingDeleteTarget}
        actorProfile={currentUserProfile}
        onClose={() => setPendingDeleteTarget(null)}
        onSubmitted={(msg) => alert(msg)}
      />

      <AnimatePresence>
        {showAiModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => !isAiBuilding && setShowAiModal(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-xl bg-white rounded-[32px] overflow-hidden shadow-2xl"
            >
              <div className="bg-primary p-8 text-white relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -mr-16 -mt-16 blur-3xl" />
                <div className="flex items-center gap-4 mb-4">
                  <div className="p-3 bg-white/20 rounded-2xl">
                    <Sparkles className="h-6 w-6" />
                  </div>
                  <div>
                    <h3 className="text-2xl font-black tracking-tight">AI Tour Magic</h3>
                    <p className="text-white/80 font-medium text-sm">Describe your tour, we'll build the details.</p>
                  </div>
                </div>
              </div>

              <div className="p-8 space-y-6">
                <div className="space-y-3">
                  <label className="text-xs font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                    <Wand2 className="h-3 w-3" /> Your Tour Prompt or Itinerary
                  </label>
                  <textarea
                    rows={6}
                    placeholder="e.g. Create a 3-day luxury tour in Ubud featuring Tegalalang Rice Terrace, Monkey Forest, and private yoga sessions. High-end dining at Locavore included."
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    className="w-full rounded-2xl border-2 border-gray-100 p-6 focus:border-primary focus:outline-none bg-gray-50/50 transition-all font-medium text-sm leading-relaxed"
                  />
                  <div className="flex items-start gap-3 p-4 bg-orange-50 rounded-xl">
                    <Lightbulb className="h-5 w-5 text-primary shrink-0" />
                    <div className="space-y-1">
                      <p className="text-[11px] text-orange-800 font-bold leading-relaxed">
                        Best Prompt Tip:
                      </p>
                      <p className="text-[10px] text-orange-700/80 font-medium leading-relaxed">
                        "Tell a story about a day in Ubud. We'll start with coffee at a local farm, then hike the Campuhan Ridge for views, and finish with a sunset dinner. Focus on the authentic Bali vibe."
                      </p>
                      <p className="text-[9px] text-primary/60 mt-1">
                        *AI will automatically add Hotel Pick-up & Drop-off.
                      </p>
                    </div>
                  </div>
                </div>

                {editingId && (
                  <div className="space-y-2 p-5 bg-gray-50 rounded-2xl border border-gray-100">
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block">AI Generation Mode</label>
                    <div className="grid grid-cols-2 gap-2 mt-1">
                      <button
                        type="button"
                        onClick={() => setAiGenMode('partial')}
                        className={cn(
                          "px-3 py-3 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all border",
                          aiGenMode === 'partial'
                            ? "bg-primary text-white border-primary shadow-md shadow-orange-100"
                            : "bg-white text-gray-500 border-gray-200 hover:bg-gray-100"
                        )}
                      >
                        Rewrite Details Only
                      </button>
                      <button
                        type="button"
                        onClick={() => setAiGenMode('complete')}
                        className={cn(
                          "px-3 py-3 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all border",
                          aiGenMode === 'complete'
                            ? "bg-primary text-white border-primary shadow-md shadow-orange-100"
                            : "bg-white text-gray-500 border-gray-200 hover:bg-gray-100"
                        )}
                      >
                        Complete Rebuild
                      </button>
                    </div>
                    <p className="text-[9.5px] text-gray-400 font-semibold leading-relaxed mt-1">
                      {aiGenMode === 'partial' 
                        ? "AI updates description, highlights, inclusions, exclusions, and terms. Preserves existing packages (pricing) and daily itinerary."
                        : "AI completely replaces every single setting of this tour with freshly generated content, including Title and Itinerary."
                      }
                    </p>
                  </div>
                )}

                <div className="flex gap-4">
                  <button
                    disabled={isAiBuilding}
                    onClick={() => setShowAiModal(false)}
                    className="flex-1 px-8 py-4 rounded-xl border border-gray-100 font-black text-xs text-gray-500 uppercase tracking-widest hover:bg-gray-50 transition-all disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={isAiBuilding || !aiPrompt.trim()}
                    onClick={handleAiGenerate}
                    className="flex-[2] bg-primary hover:bg-primary-hover text-white px-6 py-3 rounded-lg font-semibold text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    {isAiBuilding ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Mastering Your Tour...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        Generate Tour Magic
                      </>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}

        {showCopyModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowCopyModal(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-xl bg-white rounded-[32px] overflow-hidden shadow-2xl z-10"
            >
              <div className="bg-primary px-6 py-5 text-white relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -mr-16 -mt-16 blur-3xl" />
                <div className="flex items-center gap-4 mb-4">
                  <div className="p-3 bg-white/20 rounded-2xl">
                    <Copy className="h-6 w-6" />
                  </div>
                  <div>
                    <h3 className="text-2xl font-black tracking-tight font-sans">Fast Copy Elements</h3>
                    <p className="text-teal-50 font-medium text-xs">Instantly copy components of another tour and save valuable time.</p>
                  </div>
                </div>
              </div>

              <div className="p-8 space-y-6">
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block">Select Source Tour</label>
                  <EntitySearchCombobox
                    size="md"
                    options={tours
                      .filter((t) => t.id !== editingId)
                      .map((t) => ({
                        id: t.id,
                        label: t.title,
                        category: t.supplierName || 'Tour',
                        sublabel: [t.location, t.duration].filter(Boolean).join(' · ') || undefined,
                        keywords: `${t.title} ${t.location || ''} ${t.supplierName || ''}`,
                      }))}
                    value={selectedCopySourceTourId}
                    placeholder="Search existing tour to copy from..."
                    emptyLabel="No matching tours found"
                    onSelect={(opt) => setSelectedCopySourceTourId(opt ? opt.id : '')}
                  />
                </div>

                <div className="space-y-3">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest block">Select Elements to Copy</label>
                  <div className="grid grid-cols-2 gap-3.5">
                    <label className={cn(
                      "flex items-center gap-3 p-3.5 border rounded-xl cursor-pointer select-none transition-all",
                      copyPackages ? "bg-orange-50/40 border-orange-200 text-orange-950" : "bg-white border-gray-100 text-gray-500 hover:bg-gray-50"
                    )}>
                      <input 
                        type="checkbox" 
                        checked={copyPackages} 
                        onChange={() => setCopyPackages(!copyPackages)}
                        className="rounded accent-primary"
                      />
                      <div className="space-y-0.5">
                        <span className="text-xs font-black uppercase">Packages & Pricing</span>
                      </div>
                    </label>

                    <label className={cn(
                      "flex items-center gap-3 p-3.5 border rounded-xl cursor-pointer select-none transition-all",
                      copyInclusions ? "bg-orange-50/40 border-orange-200 text-orange-950" : "bg-white border-gray-100 text-gray-500 hover:bg-gray-50"
                    )}>
                      <input 
                        type="checkbox" 
                        checked={copyInclusions} 
                        onChange={() => setCopyInclusions(!copyInclusions)}
                        className="rounded accent-primary"
                      />
                      <span className="text-xs font-black uppercase">Inclusions & Exclusions</span>
                    </label>

                    <label className={cn(
                      "flex items-center gap-3 p-3.5 border rounded-xl cursor-pointer select-none transition-all",
                      copyFaqs ? "bg-orange-50/40 border-orange-200 text-orange-950" : "bg-white border-gray-100 text-gray-500 hover:bg-gray-50"
                    )}>
                      <input 
                        type="checkbox" 
                        checked={copyFaqs} 
                        onChange={() => setCopyFaqs(!copyFaqs)}
                        className="rounded accent-primary"
                      />
                      <span className="text-xs font-black uppercase">FAQs & Policies</span>
                    </label>

                    <label className={cn(
                      "flex items-center gap-3 p-3.5 border rounded-xl cursor-pointer select-none transition-all",
                      copyImportantInfo ? "bg-orange-50/40 border-orange-200 text-orange-950" : "bg-white border-gray-100 text-gray-500 hover:bg-gray-50"
                    )}>
                      <input 
                        type="checkbox" 
                        checked={copyImportantInfo} 
                        onChange={() => setCopyImportantInfo(!copyImportantInfo)}
                        className="rounded accent-primary"
                      />
                      <span className="text-xs font-black uppercase">Important Info / Terms</span>
                    </label>

                    <label className={cn(
                      "flex items-center gap-3 p-3.5 border rounded-xl cursor-pointer select-none transition-all",
                      copyHighlights ? "bg-orange-50/40 border-orange-200 text-orange-950" : "bg-white border-gray-100 text-gray-500 hover:bg-gray-50"
                    )}>
                      <input 
                        type="checkbox" 
                        checked={copyHighlights} 
                        onChange={() => setCopyHighlights(!copyHighlights)}
                        className="rounded accent-primary"
                      />
                      <span className="text-xs font-black uppercase">Highlights</span>
                    </label>

                    <label className={cn(
                      "flex items-center gap-3 p-3.5 border rounded-xl cursor-pointer select-none transition-all",
                      copyItinerary ? "bg-orange-50/40 border-orange-200 text-orange-950" : "bg-white border-gray-100 text-gray-500 hover:bg-gray-50"
                    )}>
                      <input 
                        type="checkbox" 
                        checked={copyItinerary} 
                        onChange={() => setCopyItinerary(!copyItinerary)}
                        className="rounded accent-primary"
                      />
                      <span className="text-xs font-black uppercase">Itinerary</span>
                    </label>
                  </div>
                </div>

                <div className="flex gap-4 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowCopyModal(false)}
                    className="flex-1 px-8 py-4 rounded-xl border border-gray-100 font-black text-xs text-gray-500 uppercase tracking-widest hover:bg-gray-50 transition-all cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!selectedCopySourceTourId}
                    onClick={handleFastCopyContent}
                    className="flex-[2] bg-primary hover:bg-primary-hover text-white px-6 py-3 rounded-lg font-semibold text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <Copy className="h-4 w-4" />
                    Copy selected items
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}

        {/* Reusable Platform Media Gallery Modal */}
        {isGalleryOpen && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              onClick={() => setIsGalleryOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="relative w-full max-w-4xl bg-white rounded-[32px] overflow-hidden shadow-2xl z-10 flex flex-col max-h-[90vh]"
            >
              {/* Header */}
              <div className="bg-slate-50 border-b border-slate-200 px-6 py-5 text-slate-900 relative shrink-0">
                <button
                  type="button"
                  onClick={() => setIsGalleryOpen(false)}
                  className="absolute top-5 right-5 p-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 transition-colors text-slate-600 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-3.5">
                  <div className="p-2.5 bg-brand-soft border border-brand-border rounded-lg">
                    <ImageIcon className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold tracking-tight flex items-center gap-2 text-slate-900">
                      Media Gallery <span className="bg-brand-soft text-primary-hover border border-brand-border text-[11px] font-semibold px-2 py-0.5 rounded">Explore & Pick</span>
                    </h3>
                    <p className="text-slate-500 text-xs mt-0.5">Select from images uploaded across all your tours, blogs, and itineraries.</p>
                  </div>
                </div>
              </div>

              {/* Subheader / Search & Tags */}
              <div className="p-4 md:p-6 border-b border-gray-100 flex flex-col md:flex-row gap-4 items-center justify-between bg-gray-50/50 shrink-0">
                <div className="relative w-full md:max-w-xs">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search image URL or source..."
                    value={gallerySearch}
                    onChange={(e) => setGallerySearch(e.target.value)}
                    className="w-full bg-white border border-gray-200 rounded-xl pl-10 pr-4 py-2 text-xs font-bold leading-none focus:outline-none focus:border-blue-500 transition-all"
                  />
                </div>
                
                <div className="flex gap-1.5 overflow-x-auto w-full md:w-auto scrollbar-none py-1">
                  {['all', 'unsplash', 'imgbb', 'other'].map(tab => (
                    <button
                      type="button"
                      key={tab}
                      onClick={() => setGalleryFilterTab(tab)}
                      className={cn(
                        "px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors border shrink-0 cursor-pointer",
                        galleryFilterTab === tab
                          ? "bg-primary border-primary text-white"
                          : "bg-white border-slate-200 text-slate-600 hover:text-slate-900"
                      )}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              </div>

              {/* Image Grid Content */}
              <div className="flex-1 overflow-y-auto p-6 md:p-8 bg-gray-50/30">
                {loadingGallery ? (
                  <div className="flex flex-col items-center justify-center py-20 gap-3">
                    <Loader2 className="h-8 w-8 text-blue-500 animate-spin" />
                    <p className="text-xs font-black text-gray-400 uppercase tracking-widest">Scanning platform media...</p>
                  </div>
                ) : filteredGalleryUrls.length === 0 ? (
                  <div className="text-center py-20 border-2 border-dashed border-gray-200 rounded-2xl bg-white">
                    <ImageIcon className="h-10 w-10 text-gray-300 mx-auto mb-3" />
                    <p className="text-sm font-bold text-gray-400 uppercase tracking-widest leading-none mb-1">No images found</p>
                    <p className="text-[10px] text-gray-400/80 font-medium">Try checking other categories or upload a new image first.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                    {filteredGalleryUrls.map((url) => {
                      const isSelected = gallerySelected.includes(url);
                      return (
                        <div 
                          key={url}
                          onClick={() => handleToggleSelectImage(url)}
                          className={cn(
                            "relative aspect-square rounded-2xl overflow-hidden cursor-pointer group border-4 transition-all duration-300 shadow-sm bg-white",
                            isSelected
                              ? "border-primary ring-2 ring-brand-soft"
                              : "border-transparent hover:border-slate-200"
                          )}
                        >
                          <img src={url} alt="" className="h-full w-full object-cover group-hover:scale-105 duration-500 transition-transform" referrerPolicy="no-referrer" />
                          <div className={cn(
                            "absolute inset-0 bg-black/40 transition-opacity flex items-center justify-center",
                            isSelected ? "opacity-100 bg-primary/30" : "opacity-0 group-hover:opacity-100"
                          )}>
                            {isSelected ? (
                              <div className="h-8 w-8 rounded-full bg-primary text-white flex items-center justify-center shadow-lg">
                                <Check className="h-5 w-5 stroke-[3]" />
                              </div>
                            ) : (
                              <span className="bg-white/95 text-gray-900 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider shadow-md transform translate-y-2 group-hover:translate-y-0 transition-all duration-300">
                                {isMultiSelect ? 'Select' : 'Choose'}
                              </span>
                            )}
                          </div>
                          
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-black/60 hover:bg-black/85 text-white/90 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                            title="Open direct image link"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="p-6 md:p-8 border-t border-gray-100 flex items-center justify-between bg-gray-50/50 shrink-0">
                <div className="leading-tight">
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest block">Selection Overview</span>
                  <span className="text-xs font-black text-gray-700">
                    Selected {gallerySelected.length} {isMultiSelect ? '' : '(Max 1)'} image{gallerySelected.length !== 1 ? 's' : ''}
                  </span>
                </div>
                
                <div className="flex gap-4">
                  <button
                    type="button"
                    onClick={() => setIsGalleryOpen(false)}
                    className="px-6 py-3 rounded-xl border border-gray-200 font-black text-xs text-gray-500 uppercase tracking-widest hover:bg-white bg-transparent transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={gallerySelected.length === 0}
                    onClick={handleConfirmPickImages}
                    className="px-5 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-lg font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Use Selected ({gallerySelected.length})
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Floating Image Converter Success Status Dashboard */}
      <AnimatePresence>
        {optToast && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="fixed bottom-6 right-6 z-[9999] bg-white border border-gray-100 p-4 rounded-xl shadow-2xl shadow-orange-500/10 max-w-sm w-full font-sans overflow-hidden flex flex-col gap-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-orange-500/10 flex items-center justify-center text-primary">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-xs font-black text-gray-900 tracking-tight">WebP Converter Active</h4>
                  <p className="text-[10px] font-bold text-gray-405 text-primary">Successfully Optimized</p>
                </div>
              </div>
              <button 
                onClick={() => setOptToast(null)}
                className="text-gray-300 hover:text-gray-500 transition-colors p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            
            <div className="bg-gray-50 rounded-lg p-2.5 flex flex-col gap-1.5 text-xs font-mono">
              <div className="flex justify-between items-center text-gray-500 text-[10px]">
                <span>Original file</span>
                <span className="truncate max-w-[120px] font-semibold" title={optToast.originalName}>{optToast.originalName}</span>
              </div>
              <div className="flex justify-between items-center text-gray-500 text-[10px]">
                <span>Format converted</span>
                <span className="font-extrabold text-primary bg-orange-50 px-1.5 py-0.5 rounded text-[9px] uppercase">webp</span>
              </div>
              <div className="h-px bg-gray-100" />
              <div className="flex justify-between items-center">
                <span className="text-gray-600 font-bold">Size saved</span>
                <span className="text-primary font-black">-{optToast.percentSaved}%</span>
              </div>
              <div className="flex justify-between items-center text-[10px]">
                <span className="text-gray-400">File footprint</span>
                <span className="text-gray-700 font-bold">
                  {optToast.originalSizeKb > 1024 ? `${(optToast.originalSizeKb/1024).toFixed(1)} MB` : `${optToast.originalSizeKb} KB`} → <span className="text-primary font-black">{optToast.optimizedSizeKb > 1024 ? `${(optToast.optimizedSizeKb/1024).toFixed(1)} MB` : `${optToast.optimizedSizeKb} KB`}</span>
                </span>
              </div>
            </div>
            
            <div className="flex items-center gap-1.5 text-[9px] font-semibold text-gray-400 select-none">
              <Check className="h-3 w-3 text-orange-500" />
              <span>Reduced raw footprint for lightning-fast loads!</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
