import { useState } from 'react';
import { ArrowRight, ChevronRight, ClipboardCheck, Leaf, Package, Search, ShieldAlert, Truck, Users } from 'lucide-react';
import type { Lot, Participant, Snapshot } from '../../backend/supabase/admin';
import { Badge, date, readable } from './ReviewDialog';

type Page = 'Overview' | 'Users' | 'Donations' | 'Disputes';
type Row = Participant | Lot;
const pages = ['Overview','Users','Donations','Disputes'] as const;
const tabs = {Overview: Leaf, Users, Donations: Package, Disputes: ShieldAlert};
const names = {donor:'Donors', ngo:'NGOs', volunteer:'Volunteers'};
const card = 'rounded-2xl border border-[#E8EDE2] bg-white';
const isActive = (lot: Lot) => ['available','locking','reserved','volunteer_cancelled','assigned',
  'arrived_at_donor','picked_up','in_transit','awaiting_ngo_confirmation'].includes(lot.status);

export function Dashboard({data, open}: {data: Snapshot; open: (item: Row) => void}) {
  const [page,setPage] = useState<Page>('Overview');
  const [query,setQuery] = useState('');
  const [filter,setFilter] = useState('');
  const {users,donations,impact} = data;
  const pending = users.filter(user=>user.status === 'pending');
  const reports = donations.filter(lot=>lot.issue_type);
  const unresolved = reports.filter(lot=>lot.resolution_status === 'open');
  const active = donations.filter(isActive);
  const go = (next: Page, status = '') => {
    setPage(next);
    setQuery('');
    setFilter(status);
    window.scrollTo(0,0);
  };
  const metrics = [
    {label:'Registered users', value:users.length, icon:Users, click:()=>go('Users')},
    {label:'Pending reviews', value:pending.length, icon:ClipboardCheck, click:()=>go('Users','pending')},
    {label:'Active donations', value:active.length, icon:Package, click:()=>go('Donations','active')},
    {label:'Open disputes', value:unresolved.length, icon:ShieldAlert, click:()=>go('Disputes','open')},
  ];
  const rows: Row[] = page === 'Users' ? users : page === 'Disputes' ? reports : donations;
  const normalize = (text: string) => text.trim().toLowerCase().replaceAll('_',' ');
  const search = normalize(query);
  const results = rows.filter(row=>{
    const user = 'full_name' in row;
    const status = !user && page === 'Disputes' ? row.resolution_status : row.status;
    if (filter && filter !== status && !(filter === 'active' && !user && isActive(row))) return false;
    const fields = user ? [row.full_name,row.email,row.organization,row.role,row.ngo_registration_number] :
      [row.id,row.food_name,row.donor,row.receipt_code,row.issue_type,row.details,row.reporter_name_snapshot,
       ...[...row.reservations || [], ...row.assignments || []].map(entry=>entry.name)];
    return normalize(fields.join(' ')).includes(search);
  });
  const filters = page === 'Users' ? ['pending','verified','rejected','suspended'] :
    page === 'Disputes' ? ['open','resolved'] : ['active',...new Set(donations.map(lot=>lot.status))];

  return <>
    <nav aria-label="Administration" className="border-b border-[#E8EDE2] bg-white">
      <div className="max-w-6xl mx-auto flex px-2 sm:px-6 justify-between sm:justify-start sm:gap-8">
        {pages.map(name=>{
          const Icon = tabs[name];
          return <button key={name} aria-current={page===name ? 'page' : undefined} onClick={()=>go(name)}
            className={'flex items-center gap-2 px-1 sm:px-2 py-4 text-xs sm:text-sm font-semibold border-b-2 ' +
              (page===name ? 'text-[#183D2B] border-[#C77A54]' : 'border-transparent text-[#50544C] hover:text-[#183D2B]')}>
            <Icon className="hidden sm:block" size={16}/>{name}
          </button>;
        })}
      </div>
    </nav>
    <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-9 space-y-6">
      <h1 className="text-3xl sm:text-4xl font-bold text-[#183D2B]">{page==='Overview' ? 'Platform overview' : page}</h1>
      {page==='Overview' ? <>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-5">
          {metrics.map(({label,value,icon:Icon,click})=>
            <button key={label} onClick={click} className={card+' p-4 sm:p-5 text-left hover:border-[#647C50] transition-colors'}>
              <div className="flex justify-between items-center text-[#647C50]"><Icon size={21}/><ArrowRight size={16}/></div>
              <strong className="block text-3xl text-[#183D2B] font-editorial mt-3 mb-1">{value}</strong>
              <span className="text-xs sm:text-sm">{label}</span>
            </button>)}
        </div>
        <div className="grid gap-5 md:grid-cols-[1.7fr_1fr]">
          <section className="relative overflow-hidden rounded-2xl bg-[#183D2B] text-[#F7F6F0] p-6">
            <Leaf size={196} strokeWidth={0.8} className="absolute -right-6 -top-8 opacity-10 rotate-12" />
            <h2 className="text-xl font-bold">Confirmed food rescue</h2>
            <p className="text-4xl font-editorial font-bold my-4">{impact.totalSurplusKgDiverted} kg</p>
            <p className="flex items-center gap-2 text-sm"><Truck size={17}/>{impact.completedRescuesCount} completed {impact.completedRescuesCount === 1 ? 'delivery' : 'deliveries'}</p>
            <div className="mt-5 pt-4 border-t border-white/20 flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <span>{impact.totalMealsRedistributed} estimated meals</span>
              <span>{impact.co2EquivalentPreventedKg} kg estimated CO₂e avoided</span>
            </div>
          </section>
          <section className={card+' p-6'}>
            <h2 className="font-bold text-xl text-[#183D2B] mb-3">Participants by role</h2>
            {Object.entries(names).map(([role,label])=>{
              const count = users.filter(u=>u.role===role).length;
              return <div key={role} className="mt-3 text-sm">
                <div className="flex justify-between mb-1.5"><span>{label}</span><strong>{count}</strong></div>
                <div className="rounded-full h-1.5 bg-[#E8EDE2]"><div className="rounded-full h-full bg-[#647C50]" style={{width:100*count/(users.length||1)+'%'}}/></div>
              </div>;
            })}
          </section>
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          {(['Users','Disputes'] as const).map(name=>{
            const items: Row[] = name==='Users' ? pending : unresolved;
            return <section key={name} className={card+' p-5 min-w-0'}>
              <div className="flex justify-between items-center gap-2">
                <h2 className="text-lg font-bold text-[#183D2B]">{name==='Users' ? 'Verification requests' : 'Reported issues'}</h2>
                <button className="text-sm font-semibold text-[#183D2B] py-2 shrink-0" onClick={()=>go(name,name==='Users'?'pending':'open')}>View all</button>
              </div>
              {!items.length && <p className="text-sm py-4 text-[#50544C]">No outstanding {name==='Users'?'requests':'issues'}.</p>}
              {items.slice(0,4).map(item=><button key={item.id} onClick={()=>open(item)} className="flex items-center text-left gap-3 w-full py-3 border-t border-[#E8EDE2] text-sm">
                <span className="flex-1 truncate">{'full_name' in item ? item.full_name : item.food_name}</span>
                <Badge value={'full_name' in item ? item.role : item.issue_type!}/><ChevronRight size={16}/>
              </button>)}
            </section>;
          })}
        </div>
      </> : <section className={card+' overflow-hidden'}>
        <div className="flex flex-wrap items-center gap-3 p-4">
          <label className="flex items-center gap-2 border border-[#E2DFD2] rounded-lg px-3 flex-1 min-w-[min(100%,15rem)]">
            <Search size={17}/><input type="search" aria-label="Search records" placeholder={'Search '+page.toLowerCase()} className="w-full min-w-0 py-3 text-sm"
              value={query} onChange={e=>setQuery(e.target.value)}/>
          </label>
          <select aria-label="Filter by status" className="capitalize p-3 border border-[#E2DFD2] rounded-lg text-sm max-w-full" value={filter} onChange={e=>setFilter(e.target.value)}>
            <option value="">All statuses</option>{filters.map(s=><option key={s} value={s}>{readable(s)}</option>)}
          </select>
          <span className="text-sm text-[#50544C]">{results.length} {results.length === 1 ? 'result' : 'results'}</span>
        </div>
        <table className="block sm:table w-full text-sm text-left sm:table-fixed">
          <thead className="hidden sm:table-header-group bg-[#E8EDE2] text-[#183D2B]">
            <tr>{[page==='Users'?'Participant':'Donation',page==='Users'?'Role':page==='Disputes'?'Issue':'Donor','Status',''].map(label=>
              <th key={label} className="px-4 py-3 last:w-24">{label}</th>)}</tr>
          </thead>
          <tbody className="block sm:table-row-group divide-y divide-[#E8EDE2]">
            {results.map(row=>{
              const user = 'full_name' in row;
              return <tr key={row.id} className="flex flex-wrap items-center justify-between gap-2 sm:table-row p-4 hover:bg-[#F7F6F0] [overflow-wrap:anywhere]">
                <td className="w-full sm:w-auto sm:p-4 font-semibold">{user?row.full_name:row.food_name}
                  <span className="block text-xs mt-1 text-[#50544C] font-normal">{user?row.email:row.receipt_code || date(row.created_at)}</span>
                </td>
                <td className="sm:p-4 capitalize">{user?readable(row.role):page==='Disputes'?readable(row.issue_type!):row.donor}</td>
                <td className="sm:p-4"><Badge value={!user && page==='Disputes' ? row.resolution_status! : row.status}/></td>
                <td className="sm:pr-4 text-right"><button className="rounded-lg bg-[#E8EDE2] px-3 py-3 text-[#183D2B] font-semibold" onClick={()=>open(row)}>Review</button></td>
              </tr>;
            })}
          </tbody>
        </table>
        {!results.length && <p className="text-center p-8 text-sm">No matching records.</p>}
      </section>}
    </main>
  </>;
}
