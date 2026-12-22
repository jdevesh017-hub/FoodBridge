import {
  DietaryTag,
  DonationStatus,
  FoodCategory,
  FoodDonation,
  FoodSafetyAssessment,
  FoodSafetyHistoryRecord,
  NgoDemandRequest,
  PackagingCondition,
  SafetyAssessmentOutcome,
  SafetyComplianceStatus,
  StorageCondition,
  TemperatureUnit,
} from '../../types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function asArray<T>(val: T | T[] | null | undefined): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function asSingle<T>(val: T | T[] | null | undefined): T | null {
  if (!val) return null;
  if (Array.isArray(val)) return val[0] || null;
  return val;
}

function toNum(val: unknown): number | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Maps a PostgreSQL row (with embedded PostgREST relations) to the shared
 * TypeScript FoodDonation domain model without losing decimal precision or safety details.
 */
export function mapSupabaseDonationRow(row: Record<string, any>): FoodDonation {
  const safetyRow = asSingle<Record<string, any>>(row.food_safety_assessments);
  const contactRow = asSingle<Record<string, any>>(row.donation_private_contacts);
  const reservationRows = asArray<Record<string, any>>(row.reservations);
  const assignmentRows = asArray<Record<string, any>>(row.volunteer_assignments);
  const lifecycleRows = asArray<Record<string, any>>(row.delivery_lifecycle_events);
  const safetyHistoryRows = asArray<Record<string, any>>(row.food_safety_history);
  const discrepancyRow = asSingle<Record<string, any>>(row.discrepancy_reports);
  const receiptRow = asSingle<Record<string, any>>(row.delivery_receipts);

  const status = (row.status || 'available') as DonationStatus;

  const safety: FoodSafetyAssessment = safetyRow
    ? {
        storageCondition: safetyRow.storage_condition as StorageCondition,
        temperatureCelsius: toNum(safetyRow.temperature_celsius),
        temperatureUnit: (safetyRow.temperature_unit || 'celsius') as TemperatureUnit,
        preparationTimestamp: safetyRow.preparation_timestamp,
        safeConsumeUntil: safetyRow.safe_consume_until,
        hoursSincePreparation: toNum(safetyRow.hours_since_preparation) ?? 0,
        maxSafeHoldingHours: toNum(safetyRow.max_safe_holding_hours) ?? 4,
        fssaiRuleCitation:
          safetyRow.fssai_rule_citation || 'FSSAI Surplus Food Regs (2019) / Codex CXC 39-1993',
        isAllergenLabelled: Boolean(safetyRow.is_allergen_labelled),
        isCleanPackaged: Boolean(safetyRow.is_clean_packaged),
        packagingCondition: safetyRow.packaging_condition as PackagingCondition | undefined,
        foodHandlingNotes: safetyRow.food_handling_notes ?? undefined,
        bestBeforeTimestamp: safetyRow.best_before_timestamp ?? undefined,
        complianceStatus: (safetyRow.compliance_status || 'compliant') as SafetyComplianceStatus,
        assessmentOutcome: (safetyRow.assessment_outcome ||
          'SUITABLE_FOR_REVIEW') as SafetyAssessmentOutcome,
        assessmentReasons: Array.isArray(safetyRow.assessment_reasons)
          ? safetyRow.assessment_reasons
          : [],
        missingInformation: Array.isArray(safetyRow.missing_information)
          ? safetyRow.missing_information
          : [],
        warnings: Array.isArray(safetyRow.warnings) ? safetyRow.warnings : [],
        handlingGuidance: Array.isArray(safetyRow.handling_guidance)
          ? safetyRow.handling_guidance
          : [],
        safetyNotes: Array.isArray(safetyRow.safety_notes) ? safetyRow.safety_notes : [],
        requiresColdChainTransit: Boolean(safetyRow.requires_cold_chain_transit),
        requiresThermalTransit: Boolean(safetyRow.requires_thermal_transit),
        assessedAt: safetyRow.assessed_at || row.created_at,
      }
    : {
        storageCondition: 'ambient',
        preparationTimestamp: row.created_at,
        safeConsumeUntil: row.pickup_window_end,
        hoursSincePreparation: 0,
        maxSafeHoldingHours: 4,
        fssaiRuleCitation: 'FSSAI Surplus Food Regs (2019)',
        isAllergenLabelled: false,
        isCleanPackaged: false,
        complianceStatus: 'incomplete_flagged',
        assessmentOutcome: 'INCOMPLETE_INFORMATION',
        assessmentReasons: [],
        missingInformation: ['Food safety record unavailable.'],
        warnings: [],
        handlingGuidance: [],
        safetyNotes: [],
        requiresColdChainTransit: false,
        requiresThermalTransit: false,
        assessedAt: row.created_at,
      };

  const safetyAuditHistory: FoodSafetyHistoryRecord[] = [...safetyHistoryRows]
    .sort((a, b) => new Date(a.assessed_at).getTime() - new Date(b.assessed_at).getTime())
    .map((h) => ({
      assessedAt: h.assessed_at,
      previousOutcome: (h.previous_outcome ?? undefined) as SafetyAssessmentOutcome | undefined,
      newOutcome: h.new_outcome as SafetyAssessmentOutcome,
      reasons: Array.isArray(h.reasons) ? h.reasons : [],
      warnings: Array.isArray(h.warnings) ? h.warnings : [],
      missingInformation: Array.isArray(h.missing_information) ? h.missing_information : [],
      changesSummary: h.changes_summary || '',
    }));

  const timeline: FoodDonation['timeline'] = [...lifecycleRows]
    .sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime())
    .map((ev) => ({
      status: ev.status as DonationStatus,
      timestamp: ev.occurred_at,
      actor: ev.actor_label || 'System',
      note: ev.note ?? undefined,
    }));

  // Pick active or completed reservation (do not show released/cancelled NGO on open listings)
  const effectiveReservation =
    reservationRows.find((r) => r.status === 'active') ||
    reservationRows
      .filter((r) => r.status === 'completed')
      .sort((a, b) => new Date(b.reserved_at).getTime() - new Date(a.reserved_at).getTime())[0] ||
    null;

  const effectiveAssignment =
    status === 'available' || status === 'reserved' || status === 'volunteer_cancelled'
      ? null
      : assignmentRows.find((a) => a.status === 'active' || a.status === 'disputed') ||
        assignmentRows
          .filter((a) => a.status === 'completed' || a.status === 'pickup_failed')
          .sort(
            (a, b) => new Date(b.accepted_at).getTime() - new Date(a.accepted_at).getTime()
          )[0] ||
        null;

  const donorEstimatedKg = toNum(row.donor_estimated_kg) ?? 0;

  return {
    id: row.id,
    origin: row.origin === 'curated_demo' ? 'curated_demo' : 'user_created',
    donorId: row.donor_id,
    donorName: row.donor_name_snapshot,
    donorType: row.donor_type,
    donorAddress: row.donor_address,
    donorLat: Number(row.donor_lat),
    donorLng: Number(row.donor_lng),
    donorContactPhone: contactRow?.donor_contact_phone || '',
    foodName: row.food_name,
    foodCategory: row.food_category as FoodCategory,
    description: row.description || '',
    dietaryTags: (Array.isArray(row.dietary_tags) ? row.dietary_tags : []) as DietaryTag[],
    quantity: {
      donorEstimatedKg,
      servingsEstimate: Number(row.servings_estimate ?? Math.round(donorEstimatedKg / 0.35)),
      measuredKg: toNum(row.measured_kg),
      pickupConfirmedKg: toNum(row.pickup_confirmed_kg),
      deliveredKg: toNum(row.delivered_kg),
      discrepancyKg: toNum(row.discrepancy_kg),
    },
    safety,
    safetyHistory: safetyAuditHistory.length > 0 ? safetyAuditHistory : undefined,
    pickupWindowStart: row.pickup_window_start,
    pickupWindowEnd: row.pickup_window_end,
    specialHandlingNotes: row.special_handling_notes ?? undefined,
    status,
    reservedByNgoId: effectiveReservation?.ngo_id,
    reservedByNgoName: effectiveReservation?.ngo_name_snapshot,
    ngoAddress: effectiveReservation?.ngo_address,
    ngoLat: toNum(effectiveReservation?.ngo_lat),
    ngoLng: toNum(effectiveReservation?.ngo_lng),
    assignmentId: effectiveAssignment?.status === 'active' ? effectiveAssignment.id : undefined,
    assignedVolunteerId: effectiveAssignment?.volunteer_id,
    assignedVolunteerName: effectiveAssignment?.volunteer_name_snapshot,
    volunteerPhone: effectiveAssignment?.volunteer_phone_snapshot ?? undefined,
    discrepancyReport: discrepancyRow && (discrepancyRow.resolution_status ?? 'open') === 'open'
      ? {
          reportedAt: discrepancyRow.reported_at,
          reportedByRole: discrepancyRow.reported_by_role,
          reporterName: discrepancyRow.reporter_name_snapshot,
          issueType: discrepancyRow.issue_type,
          details: discrepancyRow.details,
          actualWeightReceivedKg: toNum(discrepancyRow.actual_weight_received_kg),
        }
      : undefined,
    impactReceipt: receiptRow
      ? {
          isDemoData: receiptRow.is_demo_data,
          receiptId: receiptRow.receipt_code || receiptRow.id,
          donationId: receiptRow.donation_id,
          deliveredAt: receiptRow.delivered_at,
          donorName: receiptRow.donor_name_snapshot,
          ngoName: receiptRow.ngo_name_snapshot,
          volunteerName: receiptRow.volunteer_name_snapshot,
          foodName: receiptRow.food_name_snapshot,
          donorEstimatedKg: toNum(receiptRow.donor_estimated_kg) ?? donorEstimatedKg,
          pickupConfirmedKg: toNum(receiptRow.pickup_confirmed_kg) ?? donorEstimatedKg,
          deliveredKg: toNum(receiptRow.delivered_kg) ?? 0,
          mealsProvided: Number(receiptRow.estimated_meals ?? 0),
          co2PreventedKg: round2(toNum(receiptRow.estimated_co2e_kg) ?? 0),
          fssaiRuleCitation: receiptRow.fssai_rule_citation || safety.fssaiRuleCitation,
        }
      : undefined,
    timeline,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    photoUrl: row.photo_url ?? undefined,
  };
}

export function mapSupabaseDemandRow(row: Record<string, unknown>): NgoDemandRequest {
  return {
    id: String(row.id || ''),
    origin: row.origin === 'curated_demo' ? 'curated_demo' : 'user_created',
    ngoId: String(row.ngo_id || ''),
    ngoName: String(row.ngo_name_snapshot || ''),
    category: row.category as FoodCategory,
    requestedDailyKg: toNum(row.requested_daily_kg) ?? 0,
    servingsTarget: Number(row.servings_target ?? 0),
    requiredByDate: String(row.required_by_date || row.created_at || ''),
    urgency: (row.urgency as NgoDemandRequest['urgency']) || 'normal',
    status: (row.status as NgoDemandRequest['status']) || 'active',
    fulfilledKg: toNum(row.fulfilled_kg) ?? 0,
    notes: row.notes ? String(row.notes) : undefined,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || row.created_at || ''),
  };
}
