import React, { useState, useEffect } from 'react';
import { useOutletContext, useLocation, useNavigate } from 'react-router-dom';
import { 
  User, 
  Mail, 
  Phone, 
  Globe, 
  Calendar, 
  Camera,
  Shield,
  Bell,
  Check,
  Loader2,
  Lock,
  ChevronRight,
  LogOut,
  Wallet
} from 'lucide-react';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { updateProfile, updateEmail, updatePassword, signOut } from 'firebase/auth';
import { auth, db } from '../../lib/firebase';
import { UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import { motion, AnimatePresence } from 'motion/react';

type TabType = 'personal' | 'security' | 'notifications' | 'payout';

export default function Profile() {
  const { user, profile } = useOutletContext<{ user: any; profile: UserProfile }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<TabType>(
    (location.state as any)?.tab || 'personal'
  );
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);

  // Form states
  const [formData, setFormData] = useState({
    displayName: profile?.displayName || '',
    phoneNumber: profile?.phoneNumber || '',
    country: profile?.country || '',
    dateOfBirth: profile?.dateOfBirth || '',
    bio: profile?.bio || ''
  });

  const [payoutData, setPayoutData] = useState({
    type: profile?.payoutMethod?.type || 'bank_transfer' as 'bank_transfer' | 'paypal' | 'other',
    bankName: profile?.payoutMethod?.bankName || '',
    accountNumber: profile?.payoutMethod?.accountNumber || '',
    accountHolder: profile?.payoutMethod?.accountHolder || '',
    paypalEmail: profile?.payoutMethod?.paypalEmail || '',
    details: profile?.payoutMethod?.details || ''
  });

  const [securityData, setSecurityData] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });

  useEffect(() => {
    if (profile) {
      setFormData({
        displayName: profile.displayName || '',
        phoneNumber: profile.phoneNumber || '',
        country: profile.country || '',
        dateOfBirth: profile.dateOfBirth || '',
        bio: profile.bio || ''
      });
      if (profile.role === 'supplier') {
        setPayoutData({
          type: profile.payoutMethod?.type || 'bank_transfer',
          bankName: profile.payoutMethod?.bankName || '',
          accountNumber: profile.payoutMethod?.accountNumber || '',
          accountHolder: profile.payoutMethod?.accountHolder || '',
          paypalEmail: profile.payoutMethod?.paypalEmail || '',
          details: profile.payoutMethod?.details || ''
        });
      }
    }
  }, [profile]);

  const handlePersonalUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage(null);

    try {
      // Update Auth profile
      if (formData.displayName !== user.displayName) {
        await updateProfile(user, { displayName: formData.displayName });
      }

      // Update Firestore
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, {
        ...formData,
        updatedAt: serverTimestamp()
      });

      setMessage({ type: 'success', text: 'Profile updated successfully!' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handlePayoutUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage(null);

    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, {
        payoutMethod: payoutData,
        updatedAt: serverTimestamp()
      });

      setMessage({ type: 'success', text: 'Payout method updated successfully!' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  };

  const tabs = [
    { id: 'personal', label: 'Personal Info', icon: User },
    ...(profile?.role === 'supplier' ? [{ id: 'payout', label: 'Payout Method', icon: Wallet }] : []),
    { id: 'security', label: 'Security', icon: Shield },
    { id: 'notifications', label: 'Notifications', icon: Bell },
  ];

  return (
    <div className="max-w-4xl space-y-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-bold text-gray-900 leading-tight">Profile Settings</h1>
        <p className="text-gray-500">Manage your account settings and preferences</p>
      </div>

      <div className="bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] overflow-hidden">
        {/* Tabs */}
        <div className="flex gap-1.5 border-b border-[#EEF2F6] bg-white p-3 overflow-x-auto scrollbar-none">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as TabType)}
              className={cn(
                "flex items-center gap-1.5 py-2 px-3.5 rounded-xl text-xs md:text-sm transition-colors whitespace-nowrap cursor-pointer",
                activeTab === tab.id 
                  ? "bg-brand-soft text-primary font-semibold" 
                  : "text-slate-500 font-medium hover:bg-slate-100/70 hover:text-slate-900"
              )}
            >
              <tab.icon className="h-4 w-4 shrink-0" />
              {tab.label}
            </button>
          ))}
        </div>

        <div className="p-4 md:p-8">
          <AnimatePresence mode="wait">
            {activeTab === 'personal' && (
              <motion.div
                key="personal"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
              >
                <form onSubmit={handlePersonalUpdate} className="space-y-6">
                  <div className="flex flex-col md:flex-row gap-6 items-start">
                    <div className="relative group">
                      <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-slate-200 group-hover:border-brand-border transition-colors">
                        <img 
                          src={profile?.photoURL || user?.photoURL} 
                          alt="Avatar" 
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <button type="button" className="absolute bottom-0 right-0 p-1.5 bg-white rounded-full shadow-xs border border-slate-200 text-primary hover:bg-brand-soft transition-colors cursor-pointer">
                        <Camera className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex-1">
                      <h3 className="text-base font-bold text-slate-900 mb-1">Your Photo</h3>
                      <p className="text-sm text-slate-500 mb-3">This will be displayed on your profile and bookings.</p>
                      <div className="flex gap-3">
                        <button type="button" className="text-xs font-semibold text-primary hover:underline cursor-pointer">Change Photo</button>
                        <button type="button" className="text-xs font-semibold text-red-600 hover:underline cursor-pointer">Remove</button>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-500">Full name</label>
                      <div className="relative">
                        <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input 
                          type="text" 
                          value={formData.displayName}
                          onChange={(e) => setFormData({...formData, displayName: e.target.value})}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                          placeholder="Your full name"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5 opacity-60">
                      <label className="text-xs font-semibold text-slate-500">Email address</label>
                      <div className="relative">
                        <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input 
                          type="email" 
                          disabled
                          value={user?.email || ''}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm cursor-not-allowed"
                        />
                      </div>
                      <p className="text-[11px] text-slate-400">Email cannot be changed directly.</p>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-500">Phone number</label>
                      <div className="relative">
                        <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input 
                          type="text" 
                          value={formData.phoneNumber}
                          onChange={(e) => setFormData({...formData, phoneNumber: e.target.value})}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                          placeholder="+62 812 3456 7890"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-500">Country</label>
                      <div className="relative">
                        <Globe className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input 
                          type="text" 
                          value={formData.country}
                          onChange={(e) => setFormData({...formData, country: e.target.value})}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                          placeholder="Indonesia"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-500">Date of birth</label>
                      <div className="relative">
                        <Calendar className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input 
                          type="date" 
                          value={formData.dateOfBirth}
                          onChange={(e) => setFormData({...formData, dateOfBirth: e.target.value})}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-500">Bio / about you</label>
                    <textarea 
                      rows={4}
                      value={formData.bio}
                      onChange={(e) => setFormData({...formData, bio: e.target.value})}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                      placeholder="Tell us about yourself and your travel style..."
                    />
                  </div>

                  <div className="pt-2 flex flex-col md:flex-row gap-4">
                    <button 
                      type="submit" 
                      disabled={loading}
                      className="inline-flex items-center justify-center gap-2 px-8 py-2.5 bg-primary text-white rounded-lg font-semibold text-sm hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      Save Changes
                    </button>
                    {message && (
                      <p className={cn(
                        "text-sm font-semibold self-center",
                        message.type === 'success' ? 'text-primary' : 'text-red-600'
                      )}>
                        {message.text}
                      </p>
                    )}
                  </div>
                </form>

                <div className="mt-10 pt-6 border-t border-slate-200 md:hidden">
                  <h3 className="text-base font-bold text-slate-900 mb-1">Account Actions</h3>
                  <p className="text-sm text-slate-500 mb-4">Manage your session and account access.</p>
                  <button 
                    onClick={() => {
                      const handleLogout = async () => {
                        await signOut(auth);
                        navigate('/');
                      };
                      handleLogout();
                    }}
                    className="w-full flex items-center justify-center gap-2.5 px-6 py-3 rounded-lg bg-red-50 text-red-600 font-semibold text-sm hover:bg-red-100 transition-colors border border-red-200 cursor-pointer"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out from Account
                  </button>
                </div>
              </motion.div>
            )}

            {activeTab === 'payout' && profile?.role === 'supplier' && (
              <motion.div
                key="payout"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
              >
                <form onSubmit={handlePayoutUpdate} className="space-y-6">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 mb-1">Payout Preferences</h3>
                    <p className="text-sm text-slate-500">Configure how you would like to receive your earnings.</p>
                  </div>

                  <div className="space-y-3">
                    <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider px-0.5">Payout Type</label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {[
                        { id: 'bank_transfer', label: 'Bank Transfer', icon: Shield },
                        { id: 'paypal', label: 'PayPal', icon: Mail },
                        { id: 'other', label: 'Other Method', icon: Globe }
                      ].map((method) => (
                        <button
                          key={method.id}
                          type="button"
                          onClick={() => setPayoutData({...payoutData, type: method.id as any})}
                          className={cn(
                            "flex flex-col items-center gap-2.5 p-5 rounded-xl border transition-colors group cursor-pointer",
                            payoutData.type === method.id 
                              ? "bg-brand-soft border-primary text-primary-hover" 
                              : "bg-white border-slate-200 text-slate-500 hover:border-slate-300"
                          )}
                        >
                          <method.icon className={cn(
                            "h-5 w-5",
                            payoutData.type === method.id ? "text-primary" : "text-slate-400"
                          )} />
                          <span className="text-xs font-semibold uppercase tracking-wider">{method.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5 bg-slate-50 p-5 rounded-xl border border-slate-200">
                    {payoutData.type === 'bank_transfer' && (
                      <>
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-slate-600">Bank Name</label>
                          <input 
                            type="text" 
                            required
                            value={payoutData.bankName}
                            onChange={(e) => setPayoutData({...payoutData, bankName: e.target.value})}
                            className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                            placeholder="e.g. Bank Central Asia (BCA)"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-slate-600">Account Number</label>
                          <input 
                            type="text" 
                            required
                            value={payoutData.accountNumber}
                            onChange={(e) => setPayoutData({...payoutData, accountNumber: e.target.value})}
                            className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors font-mono"
                            placeholder="e.g. 1234567890"
                          />
                        </div>
                        <div className="space-y-1.5 md:col-span-2">
                          <label className="text-xs font-semibold text-slate-600">Account Holder Name</label>
                          <input 
                            type="text" 
                            required
                            value={payoutData.accountHolder}
                            onChange={(e) => setPayoutData({...payoutData, accountHolder: e.target.value})}
                            className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                            placeholder="e.g. Caspla Bali Group"
                          />
                        </div>
                      </>
                    )}

                    {payoutData.type === 'paypal' && (
                      <div className="space-y-1.5 md:col-span-2">
                        <label className="text-xs font-semibold text-slate-600">PayPal Email Address</label>
                        <div className="relative">
                          <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                          <input 
                            type="email" 
                            required
                            value={payoutData.paypalEmail}
                            onChange={(e) => setPayoutData({...payoutData, paypalEmail: e.target.value})}
                            className="w-full bg-white border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                            placeholder="paypal@your-business.com"
                          />
                        </div>
                      </div>
                    )}

                    {payoutData.type === 'other' && (
                      <div className="space-y-1.5 md:col-span-2">
                        <label className="text-xs font-semibold text-slate-600">Payment Details</label>
                        <textarea 
                          rows={4}
                          required
                          value={payoutData.details}
                          onChange={(e) => setPayoutData({...payoutData, details: e.target.value})}
                          className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                          placeholder="Please specify your preferred payment method and relevant details (e.g. Wise, QRIS, etc.)"
                        />
                      </div>
                    )}
                  </div>

                  <div className="pt-2 flex flex-col md:flex-row gap-4">
                    <button 
                      type="submit" 
                      disabled={loading}
                      className="inline-flex items-center justify-center gap-2 px-8 py-2.5 bg-primary text-white rounded-lg font-semibold text-sm hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      Update Payout Method
                    </button>
                    {message && (
                      <p className={cn(
                        "text-sm font-semibold self-center",
                        message.type === 'success' ? 'text-primary' : 'text-red-600'
                      )}>
                        {message.text}
                      </p>
                    )}
                  </div>
                </form>
              </motion.div>
            )}

            {activeTab === 'security' && (
              <motion.div
                key="security"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                className="space-y-6"
              >
                <div className="p-4 bg-brand-soft border border-brand-border rounded-xl flex items-start gap-3.5">
                  <Shield className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm mb-0.5">Security Recommendation</h4>
                    <p className="text-sm text-slate-600">We recommend updating your password regularly to keep your Caspla account secure.</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-4">
                    <h3 className="text-base font-bold text-slate-900 border-b border-slate-200 pb-3">Change Password</h3>
                    <div className="space-y-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-slate-500">Current password</label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                          <input type="password" placeholder="••••••••" className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors" />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-slate-500">New password</label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                          <input type="password" placeholder="••••••••" className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors" />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-slate-500">Confirm new password</label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                          <input type="password" placeholder="••••••••" className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors" />
                        </div>
                      </div>
                      <button className="w-full py-2.5 bg-primary text-white rounded-lg font-semibold text-sm hover:bg-primary-hover transition-colors cursor-pointer">Update Password</button>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <h3 className="text-base font-bold text-slate-900 border-b border-slate-200 pb-3">Account Activity</h3>
                    <div className="space-y-3">
                      {[1, 2].map((i) => (
                        <div key={i} className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <div className="p-2 bg-white border border-slate-200 rounded-md">
                              <Globe className="h-4 w-4 text-slate-400" />
                            </div>
                            <div>
                              <p className="text-xs font-semibold text-slate-900">Chrome on macOS</p>
                              <p className="text-[11px] text-slate-500">Bali, Indonesia • {i === 1 ? 'Current' : '2 days ago'}</p>
                            </div>
                          </div>
                          <button className="text-xs font-semibold text-red-600 hover:underline cursor-pointer">Log Out</button>
                        </div>
                      ))}
                    </div>
                    <button className="text-xs font-semibold text-primary hover:underline flex items-center gap-1 cursor-pointer">
                      See all login activity <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </motion.div>
            )}

            {activeTab === 'notifications' && (
              <motion.div
                key="notifications"
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -12 }}
                className="space-y-6"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
                  <div className="space-y-5">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 mb-1">Email Notifications</h3>
                      <p className="text-sm text-slate-500">Pick what you want to hear from us in your inbox.</p>
                    </div>
                    <div className="space-y-4">
                      {[
                        { label: 'Booking Updates', desc: 'Get notified about your reservation and itinerary.' },
                        { label: 'Exclusive Offers', desc: 'Be the first to know about discounts and new tours.' },
                        { label: 'Travel Safety', desc: 'Important information regarding your travel destination.' },
                      ].map((item) => (
                        <label key={item.label} className="flex items-start gap-3.5 cursor-pointer group">
                          <div className="relative flex items-center mt-0.5">
                            <input type="checkbox" defaultChecked className="w-4 h-4 rounded border-slate-300 text-primary focus:ring-primary accent-primary cursor-pointer" />
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-slate-900 group-hover:text-primary transition-colors">{item.label}</p>
                            <p className="text-xs text-slate-500 leading-relaxed">{item.desc}</p>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-5">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 mb-1">Push Notifications</h3>
                      <p className="text-sm text-slate-500">Enable real-time updates on your mobile device.</p>
                    </div>
                    <div className="p-6 bg-slate-50 rounded-xl border border-dashed border-slate-300 text-center">
                      <Bell className="h-7 w-7 text-slate-400 mx-auto mb-3" />
                      <p className="text-sm font-bold text-slate-900 mb-1.5">Enable Browser Notifications</p>
                      <p className="text-xs text-slate-500 mb-5 px-4">Receive instant alerts for booking confirmations and pick-up reminders.</p>
                      <button className="px-5 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 hover:bg-brand-soft hover:border-brand-border hover:text-primary transition-colors cursor-pointer">Enable Now</button>
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
