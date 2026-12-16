// Run in a browser with the dedicated test server in verify-analytics-isolation.mjs.
import React, { Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ImpactView } from '../src/components/impact/ImpactView';
import { NgoSupplyDemandView } from '../src/components/intelligence/NgoSupplyDemandView';
import { DonorWasteInsights } from '../src/components/intelligence/DonorWasteInsights';

const wait = () => new Promise(resolve => setTimeout(resolve, 25));
const host = document.getElementById('test');
const root = createRoot(host);

async function exercise(View, role) {
  let owner;
  const leaks = [];
  const pending = [];
  const iso = new Date().toISOString();
  const marker = id => 'private-' + id;
  const defer = fn => new Promise(resolve => pending.push(() => resolve(fn())));
  const makeLot = id => ({
    id, donorId: id, origin: 'user_created', createdAt: iso, status: 'available',
    quantity: { donorEstimatedKg: id === 'A' ? 71.23 : 81.23 }, safety: {},
    foodCategory: 'prepared_meals', timeline: [],
  });
  window.analyticsFixture = {
    publicImpact: {
      getPublicImpactSummary: async () => ({
        completedRescuesCount: 0, participatingDonorsCount: 0, participatingNgosCount: 0,
        activeVolunteersCount: 0, totalSurplusKgDiverted: 0, totalMealsRedistributed: 0,
        co2EquivalentPreventedKg: 0,
      }),
      getMyImpactSummary: () => {
        const id = owner;
        return defer(() => ({ ownerId: id, role, organizationOrUserName: marker(id),
          totalKg: 1, estimatedMeals: 3, estimatedCo2eKg: 2.5, completedDeliveriesCount: 1 }));
      },
    },
    donations: { findAnalytics: (_, id) => role === 'ngo' ? [] : defer(() => [makeLot(id)]) },
    demands: { findByNgoId: id => defer(() => [{
      id, ngoId: id, notes: marker(id), origin: 'user_created', status: 'active',
      requiredByDate: iso, createdAt: iso, requestedDailyKg: 1, servingsTarget: 3,
      category: 'prepared_meals', urgency: 'normal',
    }]) },
  };

  // React calls onRender during commit, before passive effects can clear a stale view.
  const visible = id => host.textContent.includes(role === 'donor'
    ? (id === 'A' ? '71.23' : '81.23') : marker(id));
  const check = () => {
    for (const id of ['A', 'B']) if (id !== owner && visible(id)) leaks.push(id);
  };
  async function render(id) {
    owner = id;
    const user = id ? { id, role, verified: true, fullName: 'Test' } : null;
    flushSync(() => root.render(
      <Profiler id={role} onRender={check}>
        {user || View === ImpactView
          ? <View user={user} currentUser={user} currentRole={user ? role : 'public'} />
          : null}
      </Profiler>
    ));
    await wait();
  }
  async function resolve(index, id) {
    pending[index]();
    for (let retry = 0; retry < 30 && !visible(id); retry++) await wait();
    if (!visible(id)) throw Error(role + ' did not show the current account');
  }
  await render('A');
  await resolve(0, 'A');
  await render('B');
  await render(null);
  await render('A');
  await resolve(2, 'A');
  pending[1](); // previous session completes after returning to A
  await wait();
  check();
  await render('B');
  await resolve(3, 'B');
  await render(null);
  if (leaks.length) throw Error(role + ' stale account during commit');
}

try {
  await exercise(ImpactView, 'volunteer');
  await exercise(DonorWasteInsights, 'donor');
  await exercise(NgoSupplyDemandView, 'ngo');
  await fetch('/result?pass');
} catch (error) {
  await fetch('/result?error=' + encodeURIComponent(error.message));
}
