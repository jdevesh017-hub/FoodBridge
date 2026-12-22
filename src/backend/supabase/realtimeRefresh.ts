import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { RefreshReason, RefreshScope } from '../types';

export function createRefreshSubscriber(client: SupabaseClient) {
  // Supabase reuses a channel by topic until its asynchronous leave completes.
  const leaving = new Map<string, Promise<unknown>>();

  return (scope: RefreshScope, refresh: (reason: RefreshReason) => void) => {
    const channels = new Map<string, RealtimeChannel>();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: RefreshReason | undefined;

    function schedule(reason: RefreshReason) {
      if (disposed) return;
      // A participant update also covers pool changes in the same transaction.
      pending = pending && pending !== reason ? 'account' : reason;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!disposed && pending) refresh(pending);
        pending = undefined;
      }, 400);
    }

    async function join(topic: string, reason: RefreshReason) {
      await leaving.get(topic);
      if (disposed) return;
      const channel = client.channel(topic, { config: { private: true } });
      channels.set(topic, channel);
      channel.on('broadcast', { event: 'refresh' }, () => schedule(reason));
      if (reason === 'account') {
        channel.on('broadcast', { event: 'gps' }, () => { if (!disposed) refresh('gps'); });
      }
      if (reason === 'account' && scope !== 'impact' && scope.role === 'ngo') {
        channel.on('broadcast', { event: 'demand' }, () => schedule('demand'));
      }
      // Reconcile changes between the initial read and join, and after each
      // automatic socket rejoin. Broadcast messages are not replayed.
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') schedule(reason);
      });
    }

    if (scope === 'impact') {
      void join('fb:impact', 'impact');
    } else {
      void join('fb:user:' + scope.id, 'account');
      if (scope.role !== 'donor') void join('fb:pool:' + scope.role, 'pool');
    }

    return () => {
      disposed = true;
      clearTimeout(timer);
      channels.forEach((channel, topic) => {
        const task = client.removeChannel(channel).catch(() => undefined);
        leaving.set(topic, task);
        void task.then(() => leaving.delete(topic));
      });
      channels.clear();
    };
  };
}
