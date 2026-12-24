import React, { useState, useMemo } from 'react';
import {
  Shield,
  UserCheck,
  Users,
  Check,
  RotateCcw,
  Save,
  Search,
  Sliders,
  AlertCircle,
  CheckCircle2,
  X,
  Lock,
  Sparkles,
  ExternalLink,
} from 'lucide-react';
import {
  doc,
  setDoc,
  updateDoc,
  serverTimestamp,
  collection,
  query,
  where,
  getDocs,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { UserProfile, UserRole } from '../../types';
import {
  ALL_ASSIGNABLE_ROLES,
  RBAC_MENU_MODULES,
  RBAC_CAPABILITIES,
  DEFAULT_RBAC_MATRIX,
  RbacMatrixConfig,
  RbacCapabilityKey,
  ConfigurableRole,
  getActiveRbacMatrix,
  setActiveRbacMatrix,
  normalizeRole,
  getRoleDisplayLabel,
  canAssignTargetRole,
  canEditRbacMatrix,
  canManageTargetUser,
  isProtectedOwnerEmail,
} from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';

interface RbacRoleManagerProps {
  users: UserProfile[];
  currentUserProfile: UserProfile | null;
  onOpenUserDirectory: () => void;
  onRbacMatrixUpdated?: (matrix: RbacMatrixConfig) => void;
}

export const RbacRoleManager: React.FC<RbacRoleManagerProps> = ({
  users,
  currentUserProfile,
  onOpenUserDirectory,
  onRbacMatrixUpdated,
}) => {
  const [matrix, setMatrix] = useState<RbacMatrixConfig>(() => getActiveRbacMatrix());
  const [selectedRoleTab, setSelectedRoleTab] = useState<ConfigurableRole>('manager');
  const [isSavingMatrix, setIsSavingMatrix] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Quick Assign Role state
  const [assignMode, setAssignMode] = useState<'existing' | 'email'>('existing');
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [assignEmail, setAssignEmail] = useState<string>('');
  const [assignName, setAssignName] = useState<string>('');
  const [assignRole, setAssignRole] = useState<UserRole>('reservation');
  const [isAssigning, setIsAssigning] = useState(false);

  // User list filter & search
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | UserRole>('all');
  const [userSearch, setUserSearch] = useState('');
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);

  // Per-user custom menu override modal
  const [customizingUser, setCustomizingUser] = useState<UserProfile | null>(null);
  const [customToggleEnabled, setCustomToggleEnabled] = useState(false);
  const [customSelectedModules, setCustomSelectedModules] = useState<string[]>([]);
  const [isSavingCustomUser, setIsSavingCustomUser] = useState(false);

  const currentActorRole = normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
  const currentActorEmail = currentUserProfile?.email || null;
  const currentActorUid = currentUserProfile?.uid || null;
  const canEditMatrix = canEditRbacMatrix(currentActorRole, currentActorEmail);

  const roleCounts = useMemo(() => {
    const counts: Record<string, number> = { all: users.length };
    ALL_ASSIGNABLE_ROLES.forEach(r => {
      counts[r.value] = 0;
    });
    users.forEach(u => {
      const normalized = normalizeRole(u.role, u.email);
      counts[normalized] = (counts[normalized] || 0) + 1;
    });
    return counts;
  }, [users]);

  const filteredUsers = useMemo(() => {
    return users
      .filter(u => {
        const normalized = normalizeRole(u.role, u.email);
        if (userRoleFilter !== 'all' && normalized !== userRoleFilter) return false;
        if (userSearch.trim()) {
          const q = userSearch.toLowerCase();
          const matchName = (u.displayName || '').toLowerCase().includes(q);
          const matchEmail = (u.email || '').toLowerCase().includes(q);
          const matchRole = normalized.toLowerCase().includes(q);
          if (!matchName && !matchEmail && !matchRole) return false;
        }
        return true;
      })
      .sort((a, b) => (a.displayName || a.email || '').localeCompare(b.displayName || b.email || ''));
  }, [users, userRoleFilter, userSearch]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setStatusBanner({ type, text });
    setTimeout(() => {
      setStatusBanner(prev => (prev?.text === text ? null : prev));
    }, 4500);
  };

  // 1-Click Assign Role to Existing User or Pre-Assign by Email
  const handleQuickAssignRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAssignTargetRole(currentActorRole, currentActorEmail, assignRole)) {
      showToast('error', 'Only Super Admin can assign the Super Admin or Manager role.');
      return;
    }

    setIsAssigning(true);
    try {
      if (assignMode === 'existing') {
        const target = users.find(u => u.uid === selectedUserId);
        if (!target) {
          showToast('error', 'Please select a user from the dropdown list first.');
          setIsAssigning(false);
          return;
        }
        if (
          !canManageTargetUser(
            currentActorRole,
            currentActorEmail,
            target.role,
            target.email,
            currentActorUid,
            target.uid
          )
        ) {
          showToast('error', 'You do not have permission to change this account’s role.');
          setIsAssigning(false);
          return;
        }

        const oldRole = normalizeRole(target.role, target.email);
        await updateDoc(doc(db, 'users', target.uid), {
          role: assignRole,
          updatedAt: serverTimestamp(),
        });

        await logSystemEvent({
          category: 'user',
          action: 'Assign User Role',
          entityType: 'users',
          entityId: target.uid,
          summary: `Assigned role "${getRoleDisplayLabel(assignRole)}" (${assignRole}) to ${target.displayName || target.email} (was ${oldRole})`,
          actorProfile: currentUserProfile,
        });

        showToast(
          'success',
          `Assigned ${target.displayName || target.email} to role: ${getRoleDisplayLabel(assignRole)}`
        );
        setSelectedUserId('');
      } else {
        const cleanEmail = assignEmail.trim().toLowerCase();
        if (!cleanEmail || !cleanEmail.includes('@')) {
          showToast('error', 'Please enter a valid email address.');
          setIsAssigning(false);
          return;
        }

        const existingMatch = users.find(
          u => (u.email || '').trim().toLowerCase() === cleanEmail
        );

        if (existingMatch) {
          if (
            !canManageTargetUser(
              currentActorRole,
              currentActorEmail,
              existingMatch.role,
              existingMatch.email,
              currentActorUid,
              existingMatch.uid
            )
          ) {
            showToast('error', 'You do not have permission to modify this account’s role.');
            setIsAssigning(false);
            return;
          }
          await updateDoc(doc(db, 'users', existingMatch.uid), {
            role: assignRole,
            ...(assignName.trim() ? { displayName: assignName.trim() } : {}),
            updatedAt: serverTimestamp(),
          });

          await logSystemEvent({
            category: 'user',
            action: 'Assign User Role',
            entityType: 'users',
            entityId: existingMatch.uid,
            summary: `Updated existing user ${cleanEmail} role to "${getRoleDisplayLabel(assignRole)}" (${assignRole})`,
            actorProfile: currentUserProfile,
          });

          showToast(
            'success',
            `Updated existing account ${cleanEmail} to role: ${getRoleDisplayLabel(assignRole)}`
          );
        } else {
          const q = query(collection(db, 'users'), where('email', '==', cleanEmail));
          const snap = await getDocs(q);

          if (!snap.empty) {
            const existingDoc = snap.docs[0];
            await updateDoc(doc(db, 'users', existingDoc.id), {
              role: assignRole,
              ...(assignName.trim() ? { displayName: assignName.trim() } : {}),
              updatedAt: serverTimestamp(),
            });
          } else {
            const newId = `preassigned_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            await setDoc(doc(db, 'users', newId), {
              uid: newId,
              email: cleanEmail,
              displayName: assignName.trim() || cleanEmail.split('@')[0],
              role: assignRole,
              status: 'active',
              preAssigned: true,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          await logSystemEvent({
            category: 'user',
            action: 'Pre-Assign User Role',
            entityType: 'users',
            entityId: cleanEmail,
            summary: `Pre-assigned role "${getRoleDisplayLabel(assignRole)}" (${assignRole}) to ${cleanEmail}`,
            actorProfile: currentUserProfile,
          });

          showToast(
            'success',
            `Pre-assigned ${cleanEmail} to role: ${getRoleDisplayLabel(assignRole)}. They will receive this role automatically when they sign in.`
          );
        }

        setAssignEmail('');
        setAssignName('');
      }
    } catch (err: any) {
      console.error('Error assigning role:', err);
      showToast('error', `Failed to assign role: ${err?.message || 'Permission error'}`);
    } finally {
      setIsAssigning(false);
    }
  };

  // Inline 1-Click Role Change from Table Row
  const handleInlineRoleChange = async (targetUser: UserProfile, nextRole: UserRole) => {
    if (
      !canManageTargetUser(
        currentActorRole,
        currentActorEmail,
        targetUser.role,
        targetUser.email,
        currentActorUid,
        targetUser.uid
      )
    ) {
      showToast('error', 'You do not have permission to edit this user’s role.');
      return;
    }
    if (!canAssignTargetRole(currentActorRole, currentActorEmail, nextRole)) {
      showToast('error', 'Only Super Admin can assign the Super Admin or Manager role.');
      return;
    }
    const currentRole = normalizeRole(targetUser.role, targetUser.email);
    if (currentRole === nextRole) return;

    setUpdatingUserId(targetUser.uid);
    try {
      await updateDoc(doc(db, 'users', targetUser.uid), {
        role: nextRole,
        updatedAt: serverTimestamp(),
      });

      await logSystemEvent({
        category: 'user',
        action: 'Inline Role Change',
        entityType: 'users',
        entityId: targetUser.uid,
        summary: `Changed role for ${targetUser.displayName || targetUser.email} from ${currentRole} to ${nextRole}`,
        actorProfile: currentUserProfile,
      });

      showToast(
        'success',
        `Updated ${targetUser.displayName || targetUser.email} → ${getRoleDisplayLabel(nextRole)}`
      );
    } catch (err: any) {
      console.error('Failed inline role change:', err);
      showToast('error', `Could not update role: ${err?.message || 'Unknown error'}`);
    } finally {
      setUpdatingUserId(null);
    }
  };

  // Toggle a Menu Module for the selectedRoleTab
  const handleToggleModule = (moduleId: string) => {
    if (!canEditMatrix) return;
    setMatrix(prev => {
      const currentModules = prev[selectedRoleTab]?.modules || [];
      const exists = currentModules.includes(moduleId);
      const nextModules = exists
        ? currentModules.filter(id => id !== moduleId)
        : [...currentModules, moduleId];

      return {
        ...prev,
        [selectedRoleTab]: {
          ...prev[selectedRoleTab],
          modules: nextModules,
        },
      };
    });
  };

  // Toggle an Operational Capability for the selectedRoleTab
  const handleToggleCapability = (capKey: RbacCapabilityKey) => {
    if (!canEditMatrix) return;
    setMatrix(prev => ({
      ...prev,
      [selectedRoleTab]: {
        ...prev[selectedRoleTab],
        capabilities: {
          ...prev[selectedRoleTab].capabilities,
          [capKey]: !prev[selectedRoleTab]?.capabilities?.[capKey],
        },
      },
    }));
  };

  const handleSaveMatrix = async () => {
    if (!canEditMatrix) {
      showToast('error', 'Only Super Admin can modify the global RBAC permission matrix.');
      return;
    }
    setIsSavingMatrix(true);
    try {
      await setDoc(
        doc(db, 'settings', 'rbac_config'),
        {
          matrix,
          updatedAt: serverTimestamp(),
          updatedBy: currentUserProfile?.email || currentUserProfile?.uid || 'admin',
        },
        { merge: true }
      );
      const merged = setActiveRbacMatrix(matrix);
      setMatrix(merged);
      onRbacMatrixUpdated?.(merged);

      await logSystemEvent({
        category: 'settings',
        action: 'Update RBAC Matrix',
        entityType: 'settings',
        entityId: 'rbac_config',
        summary: `Saved updated role permissions matrix (edited role: ${selectedRoleTab})`,
        actorProfile: currentUserProfile,
      });

      showToast('success', 'Role permissions matrix saved and applied across all users.');
    } catch (err: any) {
      console.error('Failed saving RBAC matrix:', err);
      showToast('error', `Failed to save permissions to Firestore: ${err?.message || 'Error'}`);
    } finally {
      setIsSavingMatrix(false);
    }
  };

  const handleResetRoleToDefault = () => {
    setMatrix(prev => ({
      ...prev,
      [selectedRoleTab]: {
        modules: [...DEFAULT_RBAC_MATRIX[selectedRoleTab].modules],
        capabilities: { ...DEFAULT_RBAC_MATRIX[selectedRoleTab].capabilities },
      },
    }));
    showToast(
      'success',
      `Reset ${getRoleDisplayLabel(selectedRoleTab)} permissions to default. Click "Save Permissions" to persist.`
    );
  };

  // Open Per-User Custom Menu Override Modal
  const openCustomUserModal = (u: UserProfile) => {
    if (
      !canManageTargetUser(
        currentActorRole,
        currentActorEmail,
        u.role,
        u.email,
        currentActorUid,
        u.uid
      )
    ) {
      showToast('error', 'You do not have permission to customize this account’s menus.');
      return;
    }
    const userRole = normalizeRole(u.role, u.email);
    const defaultRoleModules =
      userRole !== 'boss' && userRole !== 'customer'
        ? matrix[userRole]?.modules || []
        : RBAC_MENU_MODULES.map(m => m.id);
    const initialModules =
      u.useCustomPermissions && Array.isArray(u.customPermissions)
        ? u.customPermissions
        : defaultRoleModules;

    setCustomizingUser(u);
    setCustomToggleEnabled(Boolean(u.useCustomPermissions));
    setCustomSelectedModules(initialModules);
  };

  const toggleCustomUserModule = (moduleId: string) => {
    setCustomSelectedModules(prev =>
      prev.includes(moduleId) ? prev.filter(id => id !== moduleId) : [...prev, moduleId]
    );
  };

  const handleSaveCustomUserPermissions = async () => {
    if (!customizingUser) return;
    if (
      !canManageTargetUser(
        currentActorRole,
        currentActorEmail,
        customizingUser.role,
        customizingUser.email,
        currentActorUid,
        customizingUser.uid
      )
    ) {
      showToast('error', 'You do not have permission to modify this account.');
      return;
    }
    setIsSavingCustomUser(true);
    try {
      await updateDoc(doc(db, 'users', customizingUser.uid), {
        useCustomPermissions: customToggleEnabled,
        customPermissions: customToggleEnabled ? customSelectedModules : [],
        updatedAt: serverTimestamp(),
      });

      await logSystemEvent({
        category: 'user',
        action: 'Update User Custom Access',
        entityType: 'users',
        entityId: customizingUser.uid,
        summary: `${customToggleEnabled ? 'Enabled' : 'Disabled'} custom menu permissions for ${
          customizingUser.displayName || customizingUser.email
        }`,
        actorProfile: currentUserProfile,
      });

      showToast(
        'success',
        `Saved custom menu access for ${customizingUser.displayName || customizingUser.email}.`
      );
      setCustomizingUser(null);
    } catch (err: any) {
      console.error('Error saving custom user permissions:', err);
      showToast('error', `Failed to save user overrides: ${err?.message || 'Error'}`);
    } finally {
      setIsSavingCustomUser(false);
    }
  };

  const activeRoleRule = matrix[selectedRoleTab] || DEFAULT_RBAC_MATRIX[selectedRoleTab];
  const operationalModules = RBAC_MENU_MODULES.filter(m => m.section === 'operational');
  const systemModules = RBAC_MENU_MODULES.filter(m => m.section === 'system');
  const configurableRoleMetas = ALL_ASSIGNABLE_ROLES.filter(
    r => r.value !== 'boss' && r.value !== 'customer'
  );

  return (
    <div className="space-y-6">
      {/* Status Toast / Warning Banner */}
      {statusBanner && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-semibold ${
            statusBanner.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {statusBanner.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span>{statusBanner.text}</span>
          </div>
          <button
            onClick={() => setStatusBanner(null)}
            className="text-slate-400 hover:text-slate-600"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* SECTION 1: PICK A USER & ASSIGN A ROLE */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-slate-50/50">
          <div>
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-teal-600" />
              <h2 className="text-base font-bold text-slate-900">
                Pick a Role &amp; Assign to User
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Select any registered user or enter an email address, pick their role, and assign immediately.
            </p>
          </div>
          <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5 text-xs font-semibold self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setAssignMode('existing')}
              className={`px-3 py-1.5 rounded-md transition-all cursor-pointer ${
                assignMode === 'existing'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pick Registered User ({users.length})
            </button>
            <button
              type="button"
              onClick={() => setAssignMode('email')}
              className={`px-3 py-1.5 rounded-md transition-all cursor-pointer ${
                assignMode === 'email'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Assign by Email Address
            </button>
          </div>
        </div>

        <form onSubmit={handleQuickAssignRole} className="p-6 space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            {assignMode === 'existing' ? (
              <div className="lg:col-span-5">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  1. Select User Account
                </label>
                <select
                  value={selectedUserId}
                  onChange={e => {
                    const uid = e.target.value;
                    setSelectedUserId(uid);
                    const found = users.find(u => u.uid === uid);
                    if (found) {
                      const nextNorm = normalizeRole(found.role, found.email);
                      if (canAssignTargetRole(currentActorRole, currentActorEmail, nextNorm)) {
                        setAssignRole(nextNorm);
                      }
                    }
                  }}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
                  required
                >
                  <option value="">-- Choose a user ({users.length} total accounts) --</option>
                  {users
                    .filter(u =>
                      canManageTargetUser(
                        currentActorRole,
                        currentActorEmail,
                        u.role,
                        u.email,
                        currentActorUid,
                        u.uid
                      )
                    )
                    .sort((a, b) =>
                      (a.displayName || a.email || '').localeCompare(b.displayName || b.email || '')
                    )
                    .map(u => {
                      const currentRole = normalizeRole(u.role, u.email);
                      return (
                        <option key={u.uid} value={u.uid}>
                          {u.displayName || 'Unnamed'} ({u.email || 'no-email'}) — Current:{' '}
                          {getRoleDisplayLabel(currentRole)}
                        </option>
                      );
                    })}
                </select>
              </div>
            ) : (
              <>
                <div className="lg:col-span-3">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    1. User Email Address
                  </label>
                  <input
                    type="email"
                    value={assignEmail}
                    onChange={e => setAssignEmail(e.target.value)}
                    placeholder="staff@casplabali.com"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
                    required
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Display Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={assignName}
                    onChange={e => setAssignName(e.target.value)}
                    placeholder="Ketut Staff"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </>
            )}

            <div className="lg:col-span-5">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                2. Pick Role to Assign
              </label>
              <select
                value={assignRole}
                onChange={e => setAssignRole(e.target.value as UserRole)}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-teal-600 focus:outline-none"
              >
                {ALL_ASSIGNABLE_ROLES.map(roleOpt => (
                  <option
                    key={roleOpt.value}
                    value={roleOpt.value}
                    disabled={!canAssignTargetRole(currentActorRole, currentActorEmail, roleOpt.value)}
                  >
                    {roleOpt.label} ({roleOpt.category.toUpperCase()}) — {roleOpt.description}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <button
                type="submit"
                disabled={isAssigning}
                className="w-full px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <UserCheck className="w-4 h-4" />
                {isAssigning ? 'Assigning...' : 'Assign Role'}
              </button>
            </div>
          </div>

          {/* Interactive Role Picker Cards */}
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
              Or click a role pill to select it:
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
              {ALL_ASSIGNABLE_ROLES.map(r => {
                const isSelected = assignRole === r.value;
                const isDisabled = !canAssignTargetRole(currentActorRole, currentActorEmail, r.value);
                return (
                  <button
                    key={r.value}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => setAssignRole(r.value)}
                    className={`text-left p-2.5 rounded-xl border transition-all cursor-pointer ${
                      isSelected
                        ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                        : 'border-slate-200/80 bg-slate-50/60 hover:bg-white hover:border-slate-300 text-slate-800'
                    } ${isDisabled ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-bold truncate">{r.label}</span>
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded tabular-nums ${
                          isSelected
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-200/70 text-slate-600'
                        }`}
                      >
                        {roleCounts[r.value] || 0}
                      </span>
                    </div>
                    <p
                      className={`text-[10px] mt-1 line-clamp-1 ${
                        isSelected ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {r.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </form>
      </div>

      {/* SECTION 2: ALL USERS & INLINE 1-CLICK ROLE ASSIGNMENT TABLE */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-teal-600" />
              <h3 className="text-base font-bold text-slate-900">
                User Role Directory &amp; 1-Click Role Switcher
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Every account (including new Google/Email logins) appears here. Change any user&apos;s role directly using the dropdown in their row.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearch}
                onChange={e => setUserSearch(e.target.value)}
                placeholder="Search name, email, role..."
                className="pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:bg-white focus:border-teal-600 focus:outline-none w-52"
              />
            </div>
            <button
              type="button"
              onClick={onOpenUserDirectory}
              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <span>Full Staff Directory</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Role Filter Pills */}
        <div className="px-6 py-3 bg-slate-50/70 border-b border-slate-100 flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setUserRoleFilter('all')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              userRoleFilter === 'all'
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          >
            All Users ({users.length})
          </button>
          {ALL_ASSIGNABLE_ROLES.map(r => (
            <button
              key={r.value}
              type="button"
              onClick={() => setUserRoleFilter(r.value)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                userRoleFilter === r.value
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
              }`}
            >
              {r.shortLabel} ({roleCounts[r.value] || 0})
            </button>
          ))}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-400 bg-slate-50/40">
                <th className="py-3 px-6">User</th>
                <th className="py-3 px-4">Email</th>
                <th className="py-3 px-4">Assigned Role (Pick to Change)</th>
                <th className="py-3 px-4">Menu Access Mode</th>
                <th className="py-3 px-6 text-right">Custom Override</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-400">
                    No users match this filter.
                  </td>
                </tr>
              ) : (
                filteredUsers.map(u => {
                  const normalized = normalizeRole(u.role, u.email);
                  const isUpdating = updatingUserId === u.uid;
                  const isPrimaryOwner = isProtectedOwnerEmail(u.email);
                  const canManageRow = canManageTargetUser(
                    currentActorRole,
                    currentActorEmail,
                    u.role,
                    u.email,
                    currentActorUid,
                    u.uid
                  );

                  return (
                    <tr key={u.uid} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-6">
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-full bg-slate-900 text-white flex items-center justify-center text-[11px] font-bold shrink-0">
                            {(u.displayName || u.email || 'U').charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <span>{u.displayName || 'Unnamed User'}</span>
                              {(u as any).preAssigned && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                                  Pre-assigned
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono">
                              ID: {u.uid.slice(0, 10)}...
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-4 text-slate-600 font-medium">
                        {u.email || '—'}
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <select
                            value={normalized}
                            disabled={isUpdating || isPrimaryOwner || !canManageRow}
                            onChange={e =>
                              handleInlineRoleChange(u, e.target.value as UserRole)
                            }
                            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-slate-300 text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-none disabled:opacity-60 cursor-pointer"
                          >
                            {ALL_ASSIGNABLE_ROLES.map(roleOpt => (
                              <option
                                key={roleOpt.value}
                                value={roleOpt.value}
                                disabled={!canAssignTargetRole(currentActorRole, currentActorEmail, roleOpt.value)}
                              >
                                {roleOpt.label}
                              </option>
                            ))}
                          </select>
                          {isUpdating && (
                            <span className="text-[11px] text-teal-600 font-semibold animate-pulse">
                              Saving...
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        {u.useCustomPermissions ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 text-[11px] font-semibold">
                            <Sparkles className="w-3 h-3" />
                            Custom User Menus ({u.customPermissions?.length || 0})
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-medium">
                            Role Default ({getRoleDisplayLabel(normalized)})
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-6 text-right">
                        {canManageRow ? (
                          <button
                            type="button"
                            onClick={() => openCustomUserModal(u)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Sliders className="w-3.5 h-3.5 text-slate-500" />
                            <span>Customize Menus</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
                            <Lock className="w-3 h-3" />
                            <span>Protected</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SECTION 3: ROLE PERMISSIONS & MENU ACCESS MATRIX EDITOR */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-slate-50/50">
          <div>
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-teal-600" />
              <h3 className="text-base font-bold text-slate-900">
                Role Permissions &amp; Menu Access Matrix
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Configure which Operational menus, System menus, and field capabilities each role can access.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {canEditMatrix ? (
              <>
                <button
                  type="button"
                  onClick={handleResetRoleToDefault}
                  className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Role</span>
                </button>
                <button
                  type="button"
                  onClick={handleSaveMatrix}
                  disabled={isSavingMatrix}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isSavingMatrix ? 'Saving...' : 'Save Permissions'}</span>
                </button>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-600">
                <Lock className="w-3.5 h-3.5 text-slate-500" />
                <span>View Only · Super Admin required to edit matrix</span>
              </span>
            )}
          </div>
        </div>

        {/* Role Selector Tabs */}
        <div className="px-6 pt-4 border-b border-slate-100 flex items-center gap-1.5 overflow-x-auto">
          {configurableRoleMetas.map(r => {
            const active = selectedRoleTab === r.value;
            return (
              <button
                key={r.value}
                type="button"
                onClick={() => setSelectedRoleTab(r.value as ConfigurableRole)}
                className={`px-3.5 py-2.5 border-b-2 text-xs font-bold whitespace-nowrap transition-all cursor-pointer flex items-center gap-2 ${
                  active
                    ? 'border-slate-900 text-slate-900 bg-slate-50/80 rounded-t-lg'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <span>{r.label}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 tabular-nums">
                  {roleCounts[r.value] || 0}
                </span>
              </button>
            );
          })}
        </div>

        <div className="p-6 space-y-6">
          <div className="px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2.5 text-xs text-slate-600">
            <div className="flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>
                {canEditMatrix
                  ? <>Editing default access for <strong>{getRoleDisplayLabel(selectedRoleTab)}</strong>. (Super Admin always has full access to all modules.)</>
                  : <>Viewing default access for <strong>{getRoleDisplayLabel(selectedRoleTab)}</strong>. Only Super Admin can modify role policies.</>}
              </span>
            </div>
            <span className="text-[11px] font-bold text-teal-700 tabular-nums">
              {activeRoleRule?.modules?.length || 0} modules active
            </span>
          </div>

          {/* Operational Dashboard Menus */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">
              Operational Dashboard Menus
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {operationalModules.map(mod => {
                const isChecked = activeRoleRule?.modules?.includes(mod.id);
                return (
                  <label
                    key={mod.id}
                    onClick={() => handleToggleModule(mod.id)}
                    className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all select-none cursor-pointer ${
                      isChecked
                        ? 'border-teal-600/40 bg-teal-50/30'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div
                      className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0 ${
                        isChecked
                          ? 'bg-teal-600 border-teal-600 text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3" />}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-900">{mod.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {mod.description}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* System Dashboard Menus */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">
              System Dashboard Menus
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {systemModules.map(mod => {
                const isChecked = activeRoleRule?.modules?.includes(mod.id);
                return (
                  <label
                    key={mod.id}
                    onClick={() => handleToggleModule(mod.id)}
                    className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all select-none cursor-pointer ${
                      isChecked
                        ? 'border-teal-600/40 bg-teal-50/30'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div
                      className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0 ${
                        isChecked
                          ? 'bg-teal-600 border-teal-600 text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3" />}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-900">{mod.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {mod.description}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Action Capabilities */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">
              Operational &amp; Security Capabilities
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {RBAC_CAPABILITIES.map(cap => {
                const isChecked = Boolean(activeRoleRule?.capabilities?.[cap.key]);
                return (
                  <label
                    key={cap.key}
                    onClick={() => handleToggleCapability(cap.key)}
                    className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all select-none cursor-pointer ${
                      isChecked
                        ? 'border-slate-900/30 bg-slate-900/[0.03]'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div
                      className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0 ${
                        isChecked
                          ? 'bg-slate-900 border-slate-900 text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3" />}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-slate-900">{cap.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {cap.description}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* PER-USER CUSTOM MENU OVERRIDE MODAL */}
      {customizingUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Custom Menu Access: {customizingUser.displayName || customizingUser.email}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Assigned Role:{' '}
                  <strong className="text-slate-800">
                    {getRoleDisplayLabel(normalizeRole(customizingUser.role, customizingUser.email))}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCustomizingUser(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <label className="flex items-center justify-between p-4 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Enable Custom Per-User Menu Override
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    When enabled, this user will only see the specific menus checked below instead of their role&apos;s default menu list.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={customToggleEnabled}
                  onChange={e => setCustomToggleEnabled(e.target.checked)}
                  className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                />
              </label>

              <div className={customToggleEnabled ? 'space-y-4' : 'opacity-50 pointer-events-none space-y-4'}>
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Operational Menus
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {operationalModules.map(mod => {
                      const checked = customSelectedModules.includes(mod.id);
                      return (
                        <label
                          key={mod.id}
                          onClick={() => toggleCustomUserModule(mod.id)}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer ${
                            checked
                              ? 'border-teal-600 bg-teal-50/40 font-bold text-slate-900'
                              : 'border-slate-200 text-slate-700'
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded flex items-center justify-center border ${
                              checked
                                ? 'bg-teal-600 border-teal-600 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </div>
                          <span>{mod.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    System Menus
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {systemModules.map(mod => {
                      const checked = customSelectedModules.includes(mod.id);
                      return (
                        <label
                          key={mod.id}
                          onClick={() => toggleCustomUserModule(mod.id)}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer ${
                            checked
                              ? 'border-teal-600 bg-teal-50/40 font-bold text-slate-900'
                              : 'border-slate-200 text-slate-700'
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded flex items-center justify-center border ${
                              checked
                                ? 'bg-teal-600 border-teal-600 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </div>
                          <span>{mod.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCustomizingUser(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingCustomUser}
                onClick={handleSaveCustomUserPermissions}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {isSavingCustomUser ? 'Saving...' : 'Save User Access'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
