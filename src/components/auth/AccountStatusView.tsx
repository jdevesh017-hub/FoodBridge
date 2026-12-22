import React, { useState } from 'react';
import { CheckCircle2, Clock, RefreshCw, ShieldCheck, Building2, MapPin, Mail, Phone } from 'lucide-react';
import { UserProfile } from '../../types';

import { getBackendProviderAsync } from '../../backend/runtimeLoader';

const LocationPickerMap = React.lazy(() => import('../map/LocationPickerMap'));

interface AccountStatusViewProps {
  user: UserProfile;
  isSupabaseMode: boolean;
  onRefreshStatus?: () => Promise<void> | void;
  onGoToPortal: () => void;
}

const ROLE_LABELS: Record<string, string> = {
  donor: 'Food Donor',
  ngo: 'NGO / Shelter Partner',
  volunteer: 'Volunteer Courier',
};

export const AccountStatusView: React.FC<AccountStatusViewProps> = ({
  user,
  isSupabaseMode,
  onRefreshStatus,
  onGoToPortal,
}) => {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const savePin = async (lat: number, lng: number) => {
    setSaving(true);
    try {
      const provider = await getBackendProviderAsync();
      if (!provider.saveLocationPin) throw new Error();
      await provider.saveLocationPin(user.id, lat, lng);
      setEditing(false);
      setNotice('Location saved.');
      await onRefreshStatus?.();
    } catch {
      setNotice('Could not save your location. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (!onRefreshStatus) return;
    setRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
            Account Status
          </h1>
          <p className="text-sm text-[#50544C] mt-1">
            Review your email confirmation, FoodBridge verification status, and registered details.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onRefreshStatus && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="min-h-[44px] px-4 py-2 text-sm font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/60 rounded-lg transition-colors inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{refreshing ? 'Checking...' : 'Refresh Status'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onGoToPortal}
            className="min-h-[44px] px-4 py-2 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer"
          >
            Back to Overview
          </button>
        </div>
      </div>

      {/* Two-Stage Verification Checklist */}
      <div className="bg-white border border-[#E2DFD2] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#183D2B]" aria-hidden="true" />
          <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
            Verification Progress
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-lg border border-[#E2DFD2] bg-[#F7F6F0]/50 space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#647C50]">
                Step 1 · Email Address
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] px-2.5 py-0.5 rounded-full whitespace-nowrap shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#183D2B]" aria-hidden="true" />
                Confirmed
              </span>
            </div>
            <p className="text-sm text-[#252923] font-medium break-words">
              Your sign-in email (<span className="break-all">{user.email}</span>) is verified.
            </p>
            <p className="text-xs text-[#50544C]">
              Email confirmation unlocks your account profile and read-only dashboard access.
            </p>
          </div>

          <div className="p-4 rounded-lg border border-[#E2DFD2] bg-[#F7F6F0]/50 space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#647C50]">
                Step 2 · FoodBridge Verification
              </span>
              {user.verified ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] px-2.5 py-0.5 rounded-full whitespace-nowrap shrink-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#183D2B]" aria-hidden="true" />
                  Verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#C77A54] bg-[#C77A54]/10 border border-[#C77A54]/30 px-2.5 py-0.5 rounded-full whitespace-nowrap shrink-0">
                  <Clock className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                  {user.reviewHold === 'suspended' ? 'Suspended' : user.reviewHold === 'rejected' ? 'Declined' : 'Pending Review'}
                </span>
              )}
            </div>
            <p className="text-sm text-[#252923] font-medium">
              {user.verified
                ? 'Your organization or courier account is verified by a FoodBridge administrator.'
                : user.reviewHold ? 'Contact the administrator to request a review.'
                : 'Awaiting administrator approval before restricted food operations are unlocked.'}
            </p>
            <p className="text-xs text-[#50544C]">
              {user.verified
                ? 'You can now use the verified features in your portal.'
                : user.reviewHold ? 'Your account has read-only access.'
                : 'New accounts remain pending until reviewed through server-side administrative approval.'}
            </p>
          </div>
        </div>
      </div>

      {/* Registered Account Summary */}
      <div className="bg-white border border-[#E2DFD2] rounded-xl p-5 sm:p-6 space-y-4">
        <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
          Registered Profile Details
        </h2>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div className="space-y-1">
            <dt className="text-xs font-semibold text-[#647C50]">Account Holder</dt>
            <dd className="text-[#252923] font-medium">{user.fullName}</dd>
          </div>

          <div className="space-y-1">
            <dt className="text-xs font-semibold text-[#647C50]">Registered Role</dt>
            <dd className="text-[#252923] font-medium">{ROLE_LABELS[user.role] || user.role}</dd>
          </div>

          <div className="space-y-1">
            <dt className="text-xs font-semibold text-[#647C50] flex items-center gap-1">
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Email</span>
            </dt>
            <dd className="text-[#252923] break-all">{user.email}</dd>
          </div>

          <div className="space-y-1">
            <dt className="text-xs font-semibold text-[#647C50] flex items-center gap-1">
              <Phone className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Phone</span>
            </dt>
            <dd className="text-[#252923]">{user.phone}</dd>
          </div>

          {user.organizationName && (
            <div className="space-y-1">
              <dt className="text-xs font-semibold text-[#647C50] flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Organization</span>
              </dt>
              <dd className="text-[#252923] font-medium">{user.organizationName}</dd>
            </div>
          )}

          {user.ngoRegistrationNumber && (
            <div className="space-y-1">
              <dt className="text-xs font-semibold text-[#647C50]">NGO Registration Number</dt>
              <dd className="text-[#252923] font-mono text-xs">{user.ngoRegistrationNumber}</dd>
            </div>
          )}

          {user.serviceRadiusKm !== undefined && (
            <div className="space-y-1">
              <dt className="text-xs font-semibold text-[#647C50]">Maximum Delivery Distance</dt>
              <dd className="text-[#252923]">{user.serviceRadiusKm} km</dd>
            </div>
          )}

          <div className="space-y-1 sm:col-span-2">
            <dt className="text-xs font-semibold text-[#647C50] flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Registered Address</span>
            </dt>
            <dd className="text-[#252923]">{user.address}</dd>
          </div>
        </dl>
        {isSupabaseMode && (
          <div className="mt-4 space-y-3 text-xs text-[#50544C]">
            <p>{user.role === 'volunteer' ? 'Your saved pin sets the center for nearby pickups.' :
              'Changes apply to future ' + (user.role === 'donor' ? 'pickups' : 'deliveries') + ' only. Keep the pin at your registered address.'}</p>
            {editing ? (
              <React.Suspense fallback={<p>Loading map…</p>}>
                <LocationPickerMap initialLat={user.lat} initialLng={user.lng} saving={saving}
                  onCancel={() => { setEditing(false); setNotice(''); }} onConfirm={savePin} />
              </React.Suspense>
            ) : (
              <button type="button" className="min-h-10 rounded-lg bg-[#183D2B] px-4 font-semibold text-white cursor-pointer"
                onClick={() => { setEditing(true); setNotice(''); }}>Adjust saved pin</button>
            )}
            {notice && <p role="status">{notice}</p>}
          </div>
        )}
      </div>


    </div>
  );
};
