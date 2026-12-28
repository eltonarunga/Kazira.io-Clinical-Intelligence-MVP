import React, { useEffect, useState } from 'react';
import {
  User,
  Users,
  UserPlus,
  Trash2,
  ShieldCheck,
  Mail,
  Phone,
  CheckCircle2,
  LogOut,
  Key,
  Bell,
  Server,
  Save,
  Award,
  Lock,
} from 'lucide-react';
import { FacilityMember, FacilityMemberRole, UserProfile, UserRole } from '../../types';
import { apiService } from '../../services/apiService';

interface ProfileViewProps {
  activeProfile: UserProfile;
  profiles?: UserProfile[];
  onUpdateProfile: (updated: UserProfile) => void | Promise<void>;
  onSwitchProfile?: (profile: UserProfile) => void;
  onSignOut: () => void;
  onSignInAsGuest: () => void;
  onShowToast?: (title: string, msg: string, type?: 'success' | 'warn' | 'info' | 'sms' | 'audit') => void;
}

const ROLE_LABELS: Record<FacilityMemberRole, string> = {
  facility_admin: 'Facility Admin',
  clinician: 'Clinician',
  billing_officer: 'Billing Officer',
  auditor: 'Auditor (Read-Only)',
};

export const ProfileView: React.FC<ProfileViewProps> = ({
  activeProfile,
  onUpdateProfile,
  onSignOut,
  onSignInAsGuest,
  onShowToast,
}) => {
  const [name, setName] = useState(activeProfile.name);
  const [title, setTitle] = useState(activeProfile.title);
  const [phone, setPhone] = useState(activeProfile.phone || '');
  const [department, setDepartment] = useState(activeProfile.department || 'Clinical Administration');
  const [smsAlertsEnabled, setSmsAlertsEnabled] = useState(true);
  const [emailDigestEnabled, setEmailDigestEnabled] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSignOutConfirmOpen, setIsSignOutConfirmOpen] = useState(false);

  // Multi-user team management state
  const canManageTeam =
    !activeProfile.isGuest &&
    (activeProfile.role === 'facility_admin' ||
      activeProfile.role === 'moh' ||
      activeProfile.role === 'county_health');
  const [members, setMembers] = useState<FacilityMember[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<FacilityMemberRole>('billing_officer');
  const [inviteDept, setInviteDept] = useState('');
  const [isInviting, setIsInviting] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);

  useEffect(() => {
    setName(activeProfile.name);
    setTitle(activeProfile.title);
    setPhone(activeProfile.phone || '');
    setDepartment(activeProfile.department || 'Clinical Administration');
  }, [activeProfile.id, activeProfile.name, activeProfile.title, activeProfile.phone, activeProfile.department]);

  useEffect(() => {
    if (!canManageTeam) {
      setMembers([]);
      return;
    }
    let cancelled = false;
    setIsLoadingMembers(true);
    setTeamError(null);
    apiService
      .fetchFacilityMembers()
      .then(list => {
        if (!cancelled) setMembers(list);
      })
      .catch(err => {
        if (!cancelled) setTeamError(err?.message || 'Could not load facility team members.');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingMembers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canManageTeam, activeProfile.facilityCode]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const updated: UserProfile = {
        ...activeProfile,
        name: name.trim(),
        title: title.trim(),
        phone: phone.trim(),
        department: department.trim(),
      };
      await onUpdateProfile(updated);
      onShowToast?.(
        'Profile Updated',
        'Your practitioner credentials and contact details have been saved.',
        'success'
      );
    } catch (err: any) {
      onShowToast?.('Save Failed', err?.message || 'Could not update your profile.', 'warn');
    } finally {
      setIsSaving(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamError(null);
    setIsInviting(true);
    try {
      const created = await apiService.addFacilityMember({
        name: inviteName.trim(),
        email: inviteEmail.trim(),
        role: inviteRole,
        department: inviteDept.trim() || undefined,
      });
      setMembers(prev => [created, ...prev]);
      setInviteName('');
      setInviteEmail('');
      setInviteDept('');
      onShowToast?.(
        'Team Member Invited',
        `${created.name} (${created.email}) added as ${ROLE_LABELS[created.role]}.`,
        'success'
      );
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to invite team member.');
    } finally {
      setIsInviting(false);
    }
  };

  const handleMemberRoleChange = async (memberId: string, role: FacilityMemberRole) => {
    setTeamError(null);
    try {
      const updated = await apiService.updateFacilityMember(memberId, { role });
      setMembers(prev => prev.map(m => (m.id === memberId ? updated : m)));
      onShowToast?.('Role Updated', `${updated.name} is now assigned ${ROLE_LABELS[updated.role]}.`, 'success');
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to change team member role.');
    }
  };

  const handleMemberStatusToggle = async (member: FacilityMember) => {
    setTeamError(null);
    const nextStatus = member.status === 'suspended' ? 'active' : 'suspended';
    try {
      const updated = await apiService.updateFacilityMember(member.id, { status: nextStatus });
      setMembers(prev => prev.map(m => (m.id === member.id ? updated : m)));
      onShowToast?.(
        nextStatus === 'active' ? 'Access Restored' : 'Access Suspended',
        `${updated.name} is now ${updated.status}.`,
        'info'
      );
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to update access status.');
    }
  };

  const handleRemoveMember = async (member: FacilityMember) => {
    setTeamError(null);
    try {
      await apiService.removeFacilityMember(member.id);
      setMembers(prev => prev.filter(m => m.id !== member.id));
      onShowToast?.('Access Removed', `${member.name} has been removed from this facility.`, 'info');
    } catch (err: any) {
      setTeamError(err?.message || 'Failed to remove team member.');
    }
  };

  const getRoleDisplay = (role: UserRole) => {
    switch (role) {
      case 'guest':
        return {
          title: 'Guest Sandbox Evaluator',
          badge: 'bg-amber-100 text-amber-900 border-amber-300',
          desc: 'Read-only access to synthetic FHIR clinical encounters and unbilled recovery benchmarks.',
        };
      case 'county_health':
        return {
          title: 'County Health Director / MoH Liaison',
          badge: 'bg-indigo-100 text-indigo-900 border-indigo-300',
          desc: 'County-wide epidemiological oversight, DHIS2 aggregate reporting, and public health analytics.',
        };
      case 'moh':
        return {
          title: 'Ministry of Health Oversight Inspector',
          badge: 'bg-emerald-100 text-emerald-950 border-emerald-300',
          desc: 'National statutory health tariff compliance and KDPA audit inspection.',
        };
      case 'facility_admin':
      default:
        return {
          title: 'Facility Chief Medical Officer / Admin',
          badge: 'bg-emerald-100 text-emerald-950 border-emerald-300',
          desc: 'Full administrative rights over unbilled gap ledgers, SHA pre-authorizations, and team roles.',
        };
    }
  };

  const roleInfo = getRoleDisplay(activeProfile.role);

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* 1. Header Banner & Identity Card */}
      <div className="bg-surface rounded-xl border border-outline-variant/30 p-4 sm:p-6 md:p-8 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-5 sm:gap-6">
          <div className="flex items-start sm:items-center gap-3.5 sm:gap-5 min-w-0">
            <div
              className={`w-14 h-14 sm:w-16 sm:h-16 md:w-20 md:h-20 rounded-2xl flex items-center justify-center font-bold text-lg sm:text-xl md:text-2xl shrink-0 shadow-sm border border-outline-variant/20 ${
                activeProfile.avatarColor || 'bg-[#005235] text-white'
              }`}
            >
              {activeProfile.avatarMonogram}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-1.5">
                <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-on-surface tracking-tight truncate font-head">
                  {activeProfile.name}
                </h1>
                <span className={`text-[11px] sm:text-xs font-bold px-2.5 py-0.5 rounded-full border ${roleInfo.badge}`}>
                  {activeProfile.isGuest ? 'Guest Sandbox' : roleInfo.title}
                </span>
              </div>

              <p className="text-xs sm:text-sm font-medium text-on-surface-variant mb-1">
                {activeProfile.title} • <span className="text-on-surface font-semibold">{activeProfile.facilityName}</span>
              </p>

              <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs text-outline">
                <span className="font-mono bg-surface-container px-2 py-0.5 rounded border border-outline-variant/20 font-medium text-[11px]">
                  {activeProfile.facilityCode}
                </span>
                <span>•</span>
                <span className="flex items-center gap-1 text-primary font-medium text-[11px]">
                  <ShieldCheck size={14} />
                  KDPA 2019 Protected
                </span>
                <span>•</span>
                <span className="truncate max-w-[200px] sm:max-w-none text-[11px]">{activeProfile.email}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-outline-variant/15">
            {activeProfile.isGuest ? (
              <button
                onClick={onSignOut}
                className="px-3.5 py-2 bg-[#005235] hover:bg-[#004029] text-white rounded-lg text-xs font-semibold shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Lock size={14} />
                <span>Sign In with Facility Account</span>
              </button>
            ) : (
              <button
                onClick={onSignInAsGuest}
                className="px-3.5 py-2 bg-surface hover:bg-surface-container text-on-surface border border-outline-variant/30 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <User size={14} className="text-amber-600" />
                <span>Demo as Guest</span>
              </button>
            )}

            <button
              onClick={() => setIsSignOutConfirmOpen(true)}
              className="px-3.5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut size={14} />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </div>

      {/* Sign Out Confirmation Dialogue */}
      {isSignOutConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-surface rounded-xl max-w-md w-full border border-outline-variant/30 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-full bg-rose-100 text-rose-700">
                <LogOut size={20} />
              </div>
              <div>
                <h2 className="text-base font-bold text-on-surface">Confirm Sign Out</h2>
                <p className="text-xs text-on-surface-variant">Are you sure you want to end your current session?</p>
              </div>
            </div>

            <p className="text-xs text-on-surface-variant leading-relaxed bg-surface-container-low p-3 rounded-lg border border-outline-variant/20">
              Signing out clears your session token and returns you to the sign-in screen.
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={() => setIsSignOutConfirmOpen(false)}
                className="px-3.5 py-2 bg-surface hover:bg-surface-container text-on-surface border border-outline-variant/30 rounded-lg text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setIsSignOutConfirmOpen(false);
                  onSignOut();
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold shadow-xs cursor-pointer"
              >
                Yes, Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* Identity & Contact Card */}
          <div className="bg-surface rounded-xl border border-outline-variant/30 p-6 shadow-xs">
            <div className="flex items-center justify-between mb-5 pb-3 border-b border-outline-variant/20">
              <div className="flex items-center gap-2">
                <User size={18} className="text-primary" />
                <h2 className="text-base font-bold text-on-surface">Practitioner Details &amp; Contact</h2>
              </div>
              <span className="text-[11px] text-outline font-mono">KDPA Sec. 31 Regulated</span>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">
                    Full Legal / Professional Name
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs font-medium text-on-surface focus:outline-hidden focus:border-primary focus:ring-1 focus:ring-primary"
                    required
                    maxLength={120}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">
                    Official Clinical / Executive Title
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs font-medium text-on-surface focus:outline-hidden focus:border-primary focus:ring-1 focus:ring-primary"
                    required
                    maxLength={120}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">
                    Verified Account Email (Read-Only)
                  </label>
                  <div className="relative">
                    <Mail size={14} className="absolute left-3 top-2.5 text-outline" />
                    <input
                      type="email"
                      value={activeProfile.email}
                      readOnly
                      className="w-full pl-8 pr-3 py-2 bg-surface-container border border-outline-variant/30 rounded-lg text-xs font-medium text-on-surface-variant cursor-not-allowed"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">
                    Mobile Phone (SMS Alerts)
                  </label>
                  <div className="relative">
                    <Phone size={14} className="absolute left-3 top-2.5 text-outline" />
                    <input
                      type="tel"
                      value={phone}
                      onChange={e => setPhone(e.target.value)}
                      placeholder="+254 700 000 000"
                      className="w-full pl-8 pr-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs font-medium text-on-surface focus:outline-hidden focus:border-primary focus:ring-1 focus:ring-primary"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-on-surface mb-1">
                  Department / Unit
                </label>
                <input
                  type="text"
                  value={department}
                  onChange={e => setDepartment(e.target.value)}
                  maxLength={160}
                  className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs font-medium text-on-surface focus:outline-hidden focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-4 py-2 bg-[#005235] hover:bg-[#004029] text-white rounded-lg text-xs font-semibold shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Save size={14} />
                  <span>{isSaving ? 'Saving Changes...' : 'Save Profile Changes'}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Multi-User Facility Team & Role Access */}
          {canManageTeam && (
            <div className="bg-surface rounded-xl border border-outline-variant/30 p-6 shadow-xs space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-outline-variant/20">
                <div className="flex items-center gap-2">
                  <Users size={18} className="text-primary" />
                  <h2 className="text-base font-bold text-on-surface">Facility Team &amp; Role Access</h2>
                </div>
                <span className="text-[11px] font-mono text-outline">
                  {activeProfile.facilityCode}
                </span>
              </div>

              {teamError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  {teamError}
                </div>
              )}

              <form onSubmit={handleInviteMember} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <input
                  type="text"
                  value={inviteName}
                  onChange={e => setInviteName(e.target.value)}
                  placeholder="Full name"
                  required
                  className="px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs text-on-surface focus:outline-hidden focus:border-primary"
                />
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={e => setInviteEmail(e.target.value)}
                  placeholder="colleague@hospital.co.ke"
                  required
                  className="px-3 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs text-on-surface focus:outline-hidden focus:border-primary"
                />
                <select
                  value={inviteRole}
                  onChange={e => setInviteRole(e.target.value as FacilityMemberRole)}
                  className="px-2.5 py-2 bg-surface-container-low border border-outline-variant/40 rounded-lg text-xs text-on-surface"
                >
                  <option value="facility_admin">Facility Admin</option>
                  <option value="billing_officer">Billing Officer</option>
                  <option value="clinician">Clinician</option>
                  <option value="auditor">Auditor (Read-Only)</option>
                </select>
                <button
                  type="submit"
                  disabled={isInviting}
                  className="px-3 py-2 bg-[#005235] hover:bg-[#004029] text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <UserPlus size={14} />
                  <span>{isInviting ? 'Inviting...' : 'Invite User'}</span>
                </button>
              </form>

              <div className="overflow-x-auto">
                {isLoadingMembers ? (
                  <p className="text-xs text-outline py-4">Loading facility team directory...</p>
                ) : members.length === 0 ? (
                  <p className="text-xs text-on-surface-variant py-4">
                    No additional team members listed yet. Invite billing officers, clinicians, or auditors above.
                  </p>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-outline-variant/25 text-[11px] uppercase tracking-wider text-outline">
                        <th className="py-2 pr-3 font-semibold">Member</th>
                        <th className="py-2 px-3 font-semibold">Role</th>
                        <th className="py-2 px-3 font-semibold">Status</th>
                        <th className="py-2 pl-3 text-right font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant/15">
                      {members.map(member => (
                        <tr key={member.id}>
                          <td className="py-2.5 pr-3">
                            <div className="font-semibold text-on-surface">{member.name}</div>
                            <div className="text-[11px] text-outline">{member.email}</div>
                          </td>
                          <td className="py-2.5 px-3">
                            <select
                              value={member.role}
                              onChange={e =>
                                handleMemberRoleChange(member.id, e.target.value as FacilityMemberRole)
                              }
                              className="px-2 py-1 bg-surface-container-low border border-outline-variant/30 rounded text-[11px] text-on-surface"
                            >
                              <option value="facility_admin">Facility Admin</option>
                              <option value="billing_officer">Billing Officer</option>
                              <option value="clinician">Clinician</option>
                              <option value="auditor">Auditor</option>
                            </select>
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded capitalize ${
                                member.status === 'active'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : member.status === 'suspended'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {member.status}
                            </span>
                          </td>
                          <td className="py-2.5 pl-3 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => handleMemberStatusToggle(member)}
                              className="text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                            >
                              {member.status === 'suspended' ? 'Restore' : 'Suspend'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveMember(member)}
                              className="text-rose-600 hover:text-rose-800 p-1 align-middle cursor-pointer"
                              aria-label={`Remove ${member.name}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* Notification & Dispatch Preferences */}
          <div className="bg-surface rounded-xl border border-outline-variant/30 p-6 shadow-xs">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-outline-variant/20">
              <div className="flex items-center gap-2">
                <Bell size={18} className="text-primary" />
                <h2 className="text-base font-bold text-on-surface">Clinical Alert &amp; SMS Dispatch</h2>
              </div>
              <span className="text-[11px] text-primary font-bold bg-primary/10 px-2 py-0.5 rounded">
                Africa's Talking Gateway
              </span>
            </div>

            <div className="space-y-3">
              <label className="flex items-start justify-between p-3 rounded-lg border border-outline-variant/25 hover:bg-surface-container-low cursor-pointer transition-colors">
                <div className="pr-4">
                  <div className="text-xs font-bold text-on-surface">Urgent Procedural Gap SMS Alerts</div>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    Receive instant SMS notifications when unbilled high-risk procedures are flagged.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={smsAlertsEnabled}
                  onChange={e => setSmsAlertsEnabled(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded text-primary focus:ring-primary cursor-pointer"
                />
              </label>

              <label className="flex items-start justify-between p-3 rounded-lg border border-outline-variant/25 hover:bg-surface-container-low cursor-pointer transition-colors">
                <div className="pr-4">
                  <div className="text-xs font-bold text-on-surface">Daily SHA Claims Reconciliation Digest</div>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    Send end-of-day summary of submitted SHA claims, pre-authorizations, and tariff compliance rates.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={emailDigestEnabled}
                  onChange={e => setEmailDigestEnabled(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded text-primary focus:ring-primary cursor-pointer"
                />
              </label>
            </div>
          </div>

          {/* Assigned Permissions Matrix */}
          <div className="bg-surface rounded-xl border border-outline-variant/30 p-6 shadow-xs">
            <div className="flex items-center gap-2 mb-4 pb-3 border-b border-outline-variant/20">
              <Key size={18} className="text-primary" />
              <h2 className="text-base font-bold text-on-surface">Granted Role Permissions</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {activeProfile.permissions.map((perm, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-lg bg-surface-container-low border border-outline-variant/20 flex items-center gap-2 text-xs text-on-surface font-medium"
                >
                  <CheckCircle2 size={14} className="text-primary shrink-0" />
                  <span>{perm}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Col */}
        <div className="space-y-6">
          <div className="bg-surface rounded-xl border border-outline-variant/30 p-6 shadow-xs space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-outline-variant/20">
              <Award size={18} className="text-primary" />
              <h2 className="text-base font-bold text-on-surface">Statutory Registrations</h2>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20">
                <span className="text-[11px] text-outline font-semibold block uppercase tracking-wider">
                  Master Facility List (MoH)
                </span>
                <span className="font-bold text-on-surface font-mono text-sm">
                  {activeProfile.facilityCode}
                </span>
                <span className="text-[11px] text-on-surface-variant block mt-0.5">
                  Tenant-isolated facility partition
                </span>
              </div>

              <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20">
                <span className="text-[11px] text-outline font-semibold block uppercase tracking-wider">
                  KMPDC Practice License
                </span>
                <span className="font-bold text-on-surface font-mono text-sm">
                  KMPDC-LIC-2026-9921
                </span>
                <span className="text-[11px] text-emerald-800 font-medium block mt-0.5">
                  Active &amp; In Good Standing
                </span>
              </div>

              <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20">
                <span className="text-[11px] text-outline font-semibold block uppercase tracking-wider">
                  KDPA ODPC Status
                </span>
                <span className="font-bold text-on-surface font-mono text-sm">
                  DPIA In Progress
                </span>
                <span className="text-[11px] text-on-surface-variant block mt-0.5">
                  SHA-256 pseudonymised processing
                </span>
              </div>
            </div>
          </div>

          <div className="bg-surface-container-low rounded-xl border border-outline-variant/20 p-5 space-y-2.5 text-xs text-on-surface-variant">
            <div className="flex items-center gap-2 text-on-surface font-bold">
              <Server size={15} className="text-primary" />
              <span>Session Security</span>
            </div>
            <div className="space-y-1 font-mono text-[11px]">
              <div className="flex justify-between">
                <span className="text-outline">Token Format:</span>
                <span className="text-on-surface font-medium">HMAC-SHA256 v2</span>
              </div>
              <div className="flex justify-between">
                <span className="text-outline">Masking:</span>
                <span className="text-emerald-700 font-medium">SHA-256 Enabled</span>
              </div>
              <div className="flex justify-between">
                <span className="text-outline">Session TTL:</span>
                <span className="text-on-surface font-medium">24h Signed Token</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProfileView;
