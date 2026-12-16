import { useEffect, useRef, useState } from 'react';
import { Leaf, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import { resolveBackendMode } from '../../backend/config';
import { createAdminSession, type Lot, type Participant, type Snapshot } from '../../backend/supabase/admin';
import { Dashboard } from './Dashboard';
import { ReviewDialog } from './ReviewDialog';

function Brand() {
  return <div className="flex items-center gap-1 sm:gap-2 text-lg sm:text-2xl font-editorial font-bold text-[#183D2B]">
    <Leaf size={22} className="text-[#647C50]"/>FoodBridge
  </div>;
}

export default function AdminPortal() {
  if (resolveBackendMode() !== 'supabase') {
    return <main className="p-8 space-y-4"><Brand/><p>Administration requires a live FoodBridge connection.</p>
      <a href="/" className="underline">Return to FoodBridge</a></main>;
  }
  return <LivePortal/>;
}

function LivePortal() {
  const [session] = useState(createAdminSession);
  const [data,setData] = useState<Snapshot>();
  const [selected,setSelected] = useState<Participant | Lot>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const generation = useRef(0);

  function clear() {
    generation.current++;
    setData(undefined);
    setSelected(undefined);
    setNotice('');
  }
  useEffect(()=>session.onLogout(clear),[session]);

  async function refresh(credentials?: FormData) {
    const request = ++generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (credentials) await session.login(String(credentials.get('email')).trim(),String(credentials.get('password')));
      const next = await session.load();
      if (request === generation.current) setData(next);
    } catch (err) {
      if (request === generation.current) {
        clear();
        setError((err as Error).message);
        await session.logout();
      }
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <main className="min-h-screen flex items-center justify-center p-5">
    <section className="max-w-md w-full rounded-2xl p-6 sm:p-9 bg-white border border-[#E8EDE2] shadow-sm">
      <Brand/>
      <ShieldCheck size={34} className="text-[#647C50] mt-9 mb-3"/>
      <h1 className="font-bold text-3xl text-[#183D2B]">Administrator sign in</h1>
      <p className="text-sm text-[#50544C] my-3">Use your assigned administrator account.</p>
      <form className="space-y-5 mt-6" onSubmit={e=>{
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        e.currentTarget.reset();
        void refresh(fields);
      }}>
        <label className="block text-sm font-semibold">Email
          <input type="email" name="email" autoComplete="username" required className="mt-2 p-3 border border-[#E2DFD2] rounded-lg w-full font-normal"/>
        </label>
        <label className="block text-sm font-semibold">Password
          <input type="password" name="password" autoComplete="current-password" required className="mt-2 p-3 border border-[#E2DFD2] rounded-lg w-full font-normal"/>
        </label>
        {error && <p role="alert" className="text-sm border-l-4 border-[#C77A54] pl-3">{error}</p>}
        <button disabled={busy} className="rounded-lg bg-[#183D2B] text-white py-3 font-semibold w-full disabled:opacity-60">
          {busy ? 'Checking access…' : 'Sign in'}
        </button>
      </form>
    </section>
  </main>;

  return <div className="min-h-screen">
    <header className="bg-white border-b border-[#E8EDE2]">
      <div className="max-w-6xl mx-auto flex items-center gap-1 sm:gap-4 px-4 sm:px-6 py-3">
        <Brand/><span className="text-xs text-[#183D2B] bg-[#E8EDE2] px-2 py-1 rounded-full font-semibold">Admin</span>
        <button disabled={busy} aria-label="Refresh" onClick={()=>void refresh()} className="ml-auto min-h-[44px] min-w-[44px] justify-center p-2 flex gap-2 items-center text-sm font-semibold">
          <RefreshCw size={17} className={busy?'animate-spin':''}/><span className="hidden sm:inline">Refresh</span>
        </button>
        <button aria-label="Sign out" disabled={busy} onClick={async ()=>{
          clear();
          setBusy(true);
          try { await session.logout(); } finally { setBusy(false); }
        }} className="flex items-center justify-center min-w-[44px] min-h-[44px] gap-2 p-2 rounded-lg bg-[#183D2B] text-white text-sm font-semibold">
          <LogOut size={17}/><span className="hidden sm:inline">Sign out</span>
        </button>
      </div>
    </header>
    {notice && <p role="status" className="text-center text-sm bg-[#E8EDE2] p-2">{notice}</p>}
    <Dashboard data={data} open={item=>{if (!busy) {setNotice(''); setSelected(item);}}}/>
    {selected && <ReviewDialog record={selected} close={()=>setSelected(undefined)} submit={async (action,reason)=>{
      const current = generation.current;
      try {
        await session.decide(selected.id,action,reason);
      } catch (err) {
        if ((err as {code?: string}).code !== '42501') throw err;
        clear();
        setError('Administrator access required.');
        await session.logout();
        return;
      }
      if (current !== generation.current) return;
      setSelected(undefined);
      await refresh();
      setNotice('Decision recorded.');
    }}/>}
  </div>;
}
