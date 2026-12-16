import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Decision, Lot, Participant } from '../../backend/supabase/admin';

export const readable = (value: string) => value === 'ngo' ? 'NGO' : value.replaceAll('_',' ');
export const date = (value: string) => new Date(value).toLocaleString('en-IN', {dateStyle:'medium', timeStyle:'short'});

export function Badge({value}: {value: string}) {
  const attention = ['open','disputed','pending','suspended','rejected','delivery_issue'].includes(value);
  return <span className={'inline-block rounded-full px-3 py-1 text-xs font-semibold capitalize text-[#183D2B] ' +
    (attention ? 'bg-[#C77A54]/20' : 'bg-[#E8EDE2]')}>{readable(value)}</span>;
}

function Detail({label, value}: {label: string; value?: string | null}) {
  return value ? <div className="py-2.5 grid sm:grid-cols-[9rem_1fr] gap-1">
    <dt className="text-[#50544C]">{label}</dt><dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
  </div> : null;
}

function ParticipantDetails({user}: {user: Participant}) {
  return <>
    <Detail label="Role" value={readable(user.role)} />
    <Detail label="Registered" value={date(user.created_at)} />
    <Detail label="Email" value={user.email} />
    <Detail label="Email status" value={user.confirmed ? 'Confirmed' : 'Unconfirmed'} />
    <Detail label="Contact" value={user.phone} />
    <Detail label="Address" value={user.address} />
    <Detail label="Organization" value={user.organization} />
    <Detail label="Type" value={user.organization_type && readable(user.organization_type)} />
    <Detail label="Registration no." value={user.ngo_registration_number} />
    <Detail label="Service radius" value={user.service_radius_km ? user.service_radius_km + ' km' : null} />
    <Detail label="Last review" value={user.last_reason} />
  </>;
}

function LotDetails({lot}: {lot: Lot}) {
  return <>
    <Detail label="Donation ID" value={lot.id} />
    <Detail label="Donor" value={lot.donor} />
    <Detail label="Listed" value={date(lot.created_at)} />
    <Detail label="Estimated weight" value={lot.donor_estimated_kg + ' kg'} />
    <Detail label="Pickup deadline" value={date(lot.pickup_window_end)} />
    <Detail label="Picked up" value={lot.pickup_confirmed_kg && lot.pickup_confirmed_kg + ' kg' || null} />
    {lot.reservations?.map((r,i) => <Detail key={i} label="Reservation" value={[r.name,readable(r.status),date(r.at)].join(' · ')} />)}
    {lot.assignments?.map((a,i) => <Detail key={i} label="Assignment" value={[a.name,readable(a.status),date(a.at)].join(' · ')} />)}
    <Detail label="Receipt" value={lot.receipt_code || 'No receipt issued'} />
    {lot.delivered_at && <>
      <Detail label="Confirmed" value={date(lot.delivered_at)} />
      <Detail label="Received by" value={lot.receiving_supervisor_name} />
      <Detail label="Received" value={lot.delivered_kg + ' kg'} />
    </>}
    {lot.issue_type && <>
      <Detail label="Issue" value={readable(lot.issue_type)} />
      <Detail label="Reported by" value={lot.reporter_name_snapshot} />
      <Detail label="Reported" value={lot.reported_at && date(lot.reported_at)} />
      <Detail label="Details" value={lot.details} />
      {lot.actual_weight_received_kg != null && <Detail label="Reported weight" value={lot.actual_weight_received_kg + ' kg'} />}
      <Detail label="Review status" value={lot.resolution_status} />
      <Detail label="Resolved" value={lot.resolved_at && date(lot.resolved_at)} />
      <Detail label="Resolution" value={lot.resolution} />
    </>}
  </>;
}

const decisions: Record<Participant['status'], Decision[]> = {
  pending: ['approve','reject'], verified: ['suspend'], rejected: ['approve'], suspended: ['reactivate'],
};
const consequences: Record<Decision,string> = {
  approve: 'Allow this participant to use verified features.',
  reject: 'Decline verification. The account will retain read-only access.',
  suspend: 'Pause verified operations. Active commitments must be completed or released first.',
  reactivate: 'Restore verified access for this participant.',
  resolve: 'Close the report and cancel the claim. The disputed handoff stays in history without a receipt or impact credit.',
};

type Props = {
  record: Participant | Lot;
  close: () => void;
  submit: (action: Decision, reason: string) => Promise<void>;
};

export function ReviewDialog({record, close, submit}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [action,setAction] = useState<Decision>();
  const [reason,setReason] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const isUser = 'full_name' in record;
  const actions: Decision[] = isUser ? decisions[record.status] :
    record.resolution_status === 'open' && !record.receipt_code && record.status === 'disputed' ? ['resolve'] : [];
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="review-title" onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }} className="m-auto w-[min(34rem,94vw)] max-h-[90dvh] rounded-2xl p-5 sm:p-7 text-sm text-[#252923] backdrop:bg-[#183D2B]/50">
    <div className="flex justify-between items-start gap-2">
      <div className="min-w-0"><Badge value={record.status}/>
        <h2 id="review-title" className="text-2xl font-bold text-[#183D2B] mt-3 break-words">{isUser ? record.full_name : record.food_name}</h2>
      </div>
      <button disabled={busy} aria-label="Close" onClick={close} className="p-3 rounded-full hover:bg-[#E8EDE2]"><X size={18}/></button>
    </div>
    {!action ? <>
      <dl className="my-4 divide-y divide-[#E8EDE2]">{isUser ? <ParticipantDetails user={record}/> : <LotDetails lot={record}/>}</dl>
      <div className="flex flex-wrap gap-3">{actions.map(a =>
        <button key={a} className={'capitalize px-5 py-3 rounded-lg font-semibold ' +
          (a === 'reject' || a === 'suspend' ? 'bg-[#C77A54]/20 text-[#183D2B]' : 'bg-[#183D2B] text-white')}
          onClick={() => {setAction(a); ref.current?.scrollTo(0,0);}}>{a === 'resolve' ? 'Resolve dispute' : a}</button>
      )}</div>
    </> : <form className="mt-4 space-y-4" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setError('');
      try { await submit(action, reason.trim()); }
      catch (err) {
        setError((err as Error).message || 'Unable to save. Refresh and try again.');
        setBusy(false);
      }
    }}>
      <p className="bg-[#F7F6F0] rounded-lg p-4">{consequences[action]}</p>
      <label className="block font-semibold">Reason for decision
        <textarea autoFocus required maxLength={500} className="border border-[#647C50] mt-2 w-full rounded-lg p-3 font-normal" rows={4}
          value={reason} onChange={e=>setReason(e.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2 flex-wrap">
        <button disabled={busy || reason.replace(/\s/g,'').length < 3} className="bg-[#183D2B] text-white rounded-lg px-4 py-3 font-semibold disabled:opacity-50">
          {busy ? 'Saving…' : 'Confirm ' + action}
        </button>
        <button type="button" disabled={busy} className="px-4 py-3" onClick={()=>{setAction(undefined);setReason('');setError('');}}>Back</button>
      </div>
    </form>}
  </dialog>;
}
