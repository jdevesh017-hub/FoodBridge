import { NgoDemandRequest, UserRole } from '../../types';
import { IDemandRepository } from '../types';
import { storageAdapter } from '../../services/storageAdapter';

export class LocalStorageDemandRepository implements IDemandRepository {
  public findAll(): NgoDemandRequest[] {
    return storageAdapter.getDemandRequests();
  }

  public findById(id: string): NgoDemandRequest | null {
    const list = this.findAll();
    return list.find((d) => d.id === id) || null;
  }

  public findByNgoId(ngoId: string): NgoDemandRequest[] {
    const list = this.findAll();
    return list.filter((d) => d.ngoId === ngoId);
  }

  public create(demand: NgoDemandRequest): NgoDemandRequest {
    storageAdapter.addDemandRequest(demand);
    return demand;
  }

  public update(id: string, updates: Partial<NgoDemandRequest>): NgoDemandRequest | null {
    const list = this.findAll();
    const index = list.findIndex((d) => d.id === id);
    if (index === -1) return null;

    const updated: NgoDemandRequest = {
      ...list[index],
      ...updates,
    };

    list[index] = updated;
    storageAdapter.saveDemandRequests(list);
    return updated;
  }

  public createAuthorized(
    demand: NgoDemandRequest,
    actor: { id: string; role: UserRole }
  ): { success: boolean; demand?: NgoDemandRequest; error?: string } {
    if (actor.role !== 'ngo' || !actor.id) {
      return {
        success: false,
        error: 'Permission denied: Only registered NGO accounts can submit food requests.',
      };
    }

    if (demand.ngoId !== actor.id) {
      return {
        success: false,
        error: 'Permission denied: Requests can only be created for your own NGO account.',
      };
    }

    if (!Number.isFinite(demand.requestedDailyKg) || demand.requestedDailyKg <= 0) {
      return {
        success: false,
        error: 'Enter a requested daily quantity greater than 0 kg.',
      };
    }

    const record: NgoDemandRequest = {
      ...demand,
      origin: demand.origin || 'user_created',
      updatedAt: new Date().toISOString(),
    };
    storageAdapter.addDemandRequest(record);
    return { success: true, demand: record };
  }

  public updateAuthorized(
    id: string,
    updates: Partial<
      Pick<
        NgoDemandRequest,
        'category' | 'requestedDailyKg' | 'servingsTarget' | 'urgency' | 'notes' | 'requiredByDate' | 'status'
      >
    >,
    actor: { id: string; role: UserRole }
  ): { success: boolean; demand?: NgoDemandRequest; error?: string } {
    if (actor.role !== 'ngo' || !actor.id) {
      return {
        success: false,
        error: 'Permission denied: Only registered NGO accounts can update food requests.',
      };
    }

    const existing = this.findById(id);
    if (!existing) {
      return { success: false, error: 'Food request not found.' };
    }

    if (existing.ngoId !== actor.id) {
      return {
        success: false,
        error: 'Permission denied: You can only edit food requests belonging to your organization.',
      };
    }

    if (
      updates.requestedDailyKg !== undefined &&
      (!Number.isFinite(updates.requestedDailyKg) || updates.requestedDailyKg <= 0)
    ) {
      return {
        success: false,
        error: 'Enter a requested daily quantity greater than 0 kg.',
      };
    }

    const updated = this.update(id, {
      ...updates,
      updatedAt: new Date().toISOString(),
    });

    return updated ? { success: true, demand: updated } : { success: false, error: 'Update failed.' };
  }

  public cancelAuthorized(
    id: string,
    actor: { id: string; role: UserRole }
  ): { success: boolean; demand?: NgoDemandRequest; error?: string } {
    return this.updateAuthorized(id, { status: 'cancelled' }, actor);
  }

  public saveAll(demands: NgoDemandRequest[]): void {
    storageAdapter.saveDemandRequests(demands);
  }
}
