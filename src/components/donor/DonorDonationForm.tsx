import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, AlertCircle, AlertTriangle, ShieldCheck, Clock, MapPin } from 'lucide-react';
import {
  DietaryTag,
  FoodCategory,
  FoodDonation,
  PackagingCondition,
  StorageCondition,
  TemperatureUnit,
  UserProfile,
} from '../../types';
import { donationService } from '../../services/donationService';
import { evaluateFoodSafetyAssessment } from '../../services/fssaiSafetyRules';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend/runtimeLoader';
import { AccessibleModal } from '../common/AccessibleModal';

export interface DonorDonationFormProps {
  user: UserProfile;
  editingDonation?: FoodDonation | null;
  onCancel: () => void;
  onSuccess: (donation: FoodDonation, isEdit: boolean) => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onDirtyChange?: (dirty: boolean) => void;
}

type MeasurementType = 'estimated' | 'measured';

interface FieldErrors {
  foodName?: string;
  quantityKg?: string;
  storageCondition?: string;
  temperature?: string;
  prepTime?: string;
  bestBeforeDate?: string;
  packagingCondition?: string;
  isAllergenLabelled?: string;
  isCleanPackaged?: string;
  pickupBy?: string;
  service?: string;
}

const CATEGORY_OPTIONS: { value: FoodCategory; label: string }[] = [
  { value: 'prepared_meals', label: 'Prepared Cooked Meals' },
  { value: 'bakery_grains', label: 'Bakery & Grains' },
  { value: 'fresh_produce', label: 'Fresh Fruits & Vegetables' },
  { value: 'dairy_chilled', label: 'Dairy & Chilled Items' },
  { value: 'packaged_dry', label: 'Packaged Dry Food' },
];

const CATEGORY_GUIDANCE: Record<FoodCategory, { title: string; text: string }> = {
  prepared_meals: {
    title: 'Cooked meals safety guidelines',
    text: 'Keep hot meals at 65°C (149°F) or higher and arrange pickup within 4 hours of cooking. Keep chilled cooked food at 5°C (41°F) or below.',
  },
  dairy_chilled: {
    title: 'Dairy and chilled guidelines',
    text: 'Keep dairy refrigerated at 5°C (41°F) or below, or frozen at -18°C (0°F) or below. Temperature and Best-Before date are required.',
  },
  bakery_grains: {
    title: 'Bakery and grains guidelines',
    text: 'Store uncut bakery items in clean, dry containers at 25°C (77°F) or below, or freeze. Temperature reading is required when refrigerated or frozen.',
  },
  fresh_produce: {
    title: 'Fresh produce guidelines',
    text: 'Donate whole, uncut fruits and vegetables stored in a cool, ventilated space or refrigerator. Temperature reading is required when refrigerated.',
  },
  packaged_dry: {
    title: 'Packaged dry food guidelines',
    text: 'Items must have intact factory seals and a valid Best-Before date. Temperature reading is optional.',
  },
};

const STORAGE_OPTIONS_BY_CATEGORY: Record<FoodCategory, { value: StorageCondition; label: string }[]> = {
  prepared_meals: [
    { value: 'hot_held', label: 'Hot Held (65°C / 149°F or above)' },
    { value: 'refrigerated', label: 'Refrigerated (5°C / 41°F or below)' },
    { value: 'frozen', label: 'Frozen (-18°C / 0°F or below)' },
    { value: 'ambient', label: 'Room Temperature (2-hour limit)' },
  ],
  dairy_chilled: [
    { value: 'refrigerated', label: 'Refrigerated (5°C / 41°F or below)' },
    { value: 'frozen', label: 'Frozen (-18°C / 0°F or below)' },
  ],
  bakery_grains: [
    { value: 'ambient', label: 'Cool & Dry Storage (25°C or below)' },
    { value: 'refrigerated', label: 'Refrigerated (5°C / 41°F or below)' },
    { value: 'frozen', label: 'Frozen (-18°C / 0°F or below)' },
  ],
  fresh_produce: [
    { value: 'ambient', label: 'Cool & Ventilated Storage' },
    { value: 'refrigerated', label: 'Refrigerated (5°C / 41°F or below)' },
  ],
  packaged_dry: [
    { value: 'ambient', label: 'Cool & Dry Storage' },
  ],
};

const DIETARY_OPTIONS: { value: DietaryTag; label: string }[] = [
  { value: 'vegetarian', label: 'Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
  { value: 'halal', label: 'Halal' },
  { value: 'nut_free', label: 'Nut-free' },
  { value: 'dairy_free', label: 'Dairy-free' },
  { value: 'gluten_free', label: 'Gluten-free' },
];

const PACKAGING_OPTIONS: { value: PackagingCondition; label: string }[] = [
  { value: 'food_grade_sealed', label: 'Sealed food-grade containers' },
  { value: 'covered_clean', label: 'Covered clean catering pans' },
  { value: 'loose_unsealed', label: 'Open or unsealed (requires review)' },
  { value: 'damaged_packaging', label: 'Damaged packaging (not accepted)' },
];

function toLocalDateTimeInputValue(isoString: string | undefined): string {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toLocalDateInputValue(isoString: string | undefined): string {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function generateClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getInitialFormSnapshot(editingDonation?: FoodDonation | null) {
  if (editingDonation) {
    const hasMeasured = editingDonation.quantity.measuredKg !== undefined;
    const initialQty = hasMeasured
      ? String(editingDonation.quantity.measuredKg)
      : String(editingDonation.quantity.donorEstimatedKg);
    const unit: TemperatureUnit = editingDonation.safety.temperatureUnit || 'celsius';
    let initialTemp = '';
    if (editingDonation.safety.temperatureCelsius !== undefined) {
      initialTemp =
        unit === 'fahrenheit'
          ? String(Math.round(((editingDonation.safety.temperatureCelsius * 9) / 5 + 32) * 10) / 10)
          : String(editingDonation.safety.temperatureCelsius);
    }

    return {
      foodName: editingDonation.foodName,
      foodCategory: editingDonation.foodCategory,
      quantityKg: initialQty,
      measurementType: (hasMeasured ? 'measured' : 'estimated') as MeasurementType,
      dietaryTags: [...editingDonation.dietaryTags],
      description: editingDonation.description || '',
      storageCondition: editingDonation.safety.storageCondition,
      temperatureInput: initialTemp,
      temperatureUnit: unit,
      prepTimeLocal: toLocalDateTimeInputValue(editingDonation.safety.preparationTimestamp),
      bestBeforeDate: toLocalDateInputValue(editingDonation.safety.bestBeforeTimestamp),
      packagingCondition:
        editingDonation.safety.packagingCondition ||
        (editingDonation.safety.isCleanPackaged ? 'food_grade_sealed' : 'loose_unsealed'),
      isAllergenLabelled: editingDonation.safety.isAllergenLabelled,
      isCleanPackaged: editingDonation.safety.isCleanPackaged,
      pickupByLocal: toLocalDateTimeInputValue(editingDonation.pickupWindowEnd),
      specialNotes: editingDonation.specialHandlingNotes || '',
    };
  }

  return {
    foodName: '',
    foodCategory: 'prepared_meals' as FoodCategory,
    quantityKg: '',
    measurementType: 'estimated' as MeasurementType,
    dietaryTags: [] as DietaryTag[],
    description: '',
    storageCondition: '' as StorageCondition | '',
    temperatureInput: '',
    temperatureUnit: 'celsius' as TemperatureUnit,
    prepTimeLocal: '',
    bestBeforeDate: '',
    packagingCondition: '' as PackagingCondition | '',
    isAllergenLabelled: false,
    isCleanPackaged: false,
    pickupByLocal: '',
    specialNotes: '',
  };
}

export const DonorDonationForm: React.FC<DonorDonationFormProps> = ({
  user,
  editingDonation = null,
  onCancel,
  onSuccess,
  onShowToast,
  onDirtyChange,
}) => {
  const isEditMode = Boolean(editingDonation);
  const initialSnapshot = useMemo(() => getInitialFormSnapshot(editingDonation), [editingDonation]);

  // Section 1: Food Details
  const [foodName, setFoodName] = useState(initialSnapshot.foodName);
  const [foodCategory, setFoodCategory] = useState<FoodCategory>(initialSnapshot.foodCategory);
  const [quantityKg, setQuantityKg] = useState(initialSnapshot.quantityKg);
  const [measurementType, setMeasurementType] = useState<MeasurementType>(initialSnapshot.measurementType);
  const [dietaryTags, setDietaryTags] = useState<DietaryTag[]>(initialSnapshot.dietaryTags);
  const [description, setDescription] = useState(initialSnapshot.description);

  // Section 2: Food Safety
  const [storageCondition, setStorageCondition] = useState<StorageCondition | ''>(initialSnapshot.storageCondition);
  const [temperatureInput, setTemperatureInput] = useState(initialSnapshot.temperatureInput);
  const [temperatureUnit, setTemperatureUnit] = useState<TemperatureUnit>(initialSnapshot.temperatureUnit);
  const [prepTimeLocal, setPrepTimeLocal] = useState(initialSnapshot.prepTimeLocal);
  const [bestBeforeDate, setBestBeforeDate] = useState(initialSnapshot.bestBeforeDate);
  const [packagingCondition, setPackagingCondition] = useState<PackagingCondition | ''>(initialSnapshot.packagingCondition);
  const [isAllergenLabelled, setIsAllergenLabelled] = useState(initialSnapshot.isAllergenLabelled);
  const [isCleanPackaged, setIsCleanPackaged] = useState(initialSnapshot.isCleanPackaged);

  // Section 3: Pickup Details
  const [pickupByLocal, setPickupByLocal] = useState(initialSnapshot.pickupByLocal);
  const [specialNotes, setSpecialNotes] = useState(initialSnapshot.specialNotes);

  // Validation, submission state & duplicate-submit idempotency
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const [errors, setErrors] = useState<FieldErrors>({});
  const [showDiscardModal, setShowDiscardModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const clientRequestIdRef = useRef<string>(generateClientRequestId());

  // Reset idempotency token when switching form snapshot
  useEffect(() => {
    clientRequestIdRef.current = generateClientRequestId();
  }, [initialSnapshot]);

  // Sync state if switched between Create and Edit or between different Edit records
  useEffect(() => {
    setFoodName(initialSnapshot.foodName);
    setFoodCategory(initialSnapshot.foodCategory);
    setQuantityKg(initialSnapshot.quantityKg);
    setMeasurementType(initialSnapshot.measurementType);
    setDietaryTags(initialSnapshot.dietaryTags);
    setDescription(initialSnapshot.description);
    setStorageCondition(initialSnapshot.storageCondition);
    setTemperatureInput(initialSnapshot.temperatureInput);
    setTemperatureUnit(initialSnapshot.temperatureUnit);
    setPrepTimeLocal(initialSnapshot.prepTimeLocal);
    setBestBeforeDate(initialSnapshot.bestBeforeDate);
    setPackagingCondition(initialSnapshot.packagingCondition);
    setIsAllergenLabelled(initialSnapshot.isAllergenLabelled);
    setIsCleanPackaged(initialSnapshot.isCleanPackaged);
    setPickupByLocal(initialSnapshot.pickupByLocal);
    setSpecialNotes(initialSnapshot.specialNotes);
    setErrors({});
  }, [initialSnapshot]);

  const isDirty = useMemo(() => {
    return (
      foodName !== initialSnapshot.foodName ||
      foodCategory !== initialSnapshot.foodCategory ||
      quantityKg !== initialSnapshot.quantityKg ||
      measurementType !== initialSnapshot.measurementType ||
      dietaryTags.join(',') !== initialSnapshot.dietaryTags.join(',') ||
      description !== initialSnapshot.description ||
      storageCondition !== initialSnapshot.storageCondition ||
      temperatureInput !== initialSnapshot.temperatureInput ||
      temperatureUnit !== initialSnapshot.temperatureUnit ||
      prepTimeLocal !== initialSnapshot.prepTimeLocal ||
      bestBeforeDate !== initialSnapshot.bestBeforeDate ||
      packagingCondition !== initialSnapshot.packagingCondition ||
      isAllergenLabelled !== initialSnapshot.isAllergenLabelled ||
      isCleanPackaged !== initialSnapshot.isCleanPackaged ||
      pickupByLocal !== initialSnapshot.pickupByLocal ||
      specialNotes !== initialSnapshot.specialNotes
    );
  }, [
    foodName,
    foodCategory,
    quantityKg,
    measurementType,
    dietaryTags,
    description,
    storageCondition,
    temperatureInput,
    temperatureUnit,
    prepTimeLocal,
    bestBeforeDate,
    packagingCondition,
    isAllergenLabelled,
    isCleanPackaged,
    pickupByLocal,
    specialNotes,
    initialSnapshot,
  ]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Derived display calculations
  const parsedQuantity = Number(quantityKg);
  const estimatedMeals =
    quantityKg.trim() !== '' && !isNaN(parsedQuantity) && parsedQuantity > 0
      ? Math.round(parsedQuantity / 0.35)
      : null;

  const showsBestBefore = ['dairy_chilled', 'bakery_grains', 'packaged_dry'].includes(foodCategory);
  const requiresBestBefore = ['dairy_chilled', 'packaged_dry'].includes(foodCategory);
  const requiresTemperature =
    ['prepared_meals', 'dairy_chilled'].includes(foodCategory) ||
    storageCondition === 'hot_held' ||
    storageCondition === 'refrigerated' ||
    storageCondition === 'frozen';

  const storageOptions = STORAGE_OPTIONS_BY_CATEGORY[foodCategory];

  const handleCategoryChange = (nextCategory: FoodCategory) => {
    setFoodCategory(nextCategory);
    const allowed = STORAGE_OPTIONS_BY_CATEGORY[nextCategory].map((opt) => opt.value);
    if (storageCondition && !allowed.includes(storageCondition)) {
      setStorageCondition('');
    }
    if (!['dairy_chilled', 'bakery_grains', 'packaged_dry'].includes(nextCategory)) {
      setBestBeforeDate('');
      setErrors((prev) => ({ ...prev, bestBeforeDate: undefined }));
    }
    setErrors((prev) => ({ ...prev, temperature: undefined, storageCondition: undefined, service: undefined }));
  };

  const handleMeasurementTypeChange = (nextType: MeasurementType) => {
    if (nextType === measurementType) return;
    if (editingDonation) {
      const origEst = String(editingDonation.quantity.donorEstimatedKg);
      const origMeas =
        editingDonation.quantity.measuredKg !== undefined
          ? String(editingDonation.quantity.measuredKg)
          : undefined;
      if (nextType === 'estimated' && origMeas !== undefined && quantityKg === origMeas) {
        setQuantityKg(origEst);
      } else if (nextType === 'measured' && origMeas !== undefined && quantityKg === origEst) {
        setQuantityKg(origMeas);
      }
    }
    setMeasurementType(nextType);
  };

  const handleUnitSwitch = (targetUnit: TemperatureUnit) => {
    if (targetUnit === temperatureUnit) return;
    if (temperatureInput.trim() !== '' && !isNaN(Number(temperatureInput))) {
      const currentVal = Number(temperatureInput);
      const converted =
        targetUnit === 'fahrenheit'
          ? Math.round(((currentVal * 9) / 5 + 32) * 10) / 10
          : Math.round(((currentVal - 32) * (5 / 9)) * 10) / 10;
      setTemperatureInput(String(converted));
    }
    setTemperatureUnit(targetUnit);
  };

  const toggleDietaryTag = (tag: DietaryTag) => {
    setDietaryTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  // Live preview of safety evaluation when key safety values exist (advisory guidance before submit)
  const safetyPreview = useMemo(() => {
    if (!prepTimeLocal || !storageCondition) return null;
    const prepDate = new Date(prepTimeLocal);
    if (isNaN(prepDate.getTime())) return null;
    const tempVal =
      temperatureInput.trim() !== '' && !isNaN(Number(temperatureInput))
        ? Number(temperatureInput)
        : undefined;

    return evaluateFoodSafetyAssessment({
      category: foodCategory,
      storageCondition,
      temperature: tempVal,
      temperatureUnit,
      preparationTimestamp: prepDate.toISOString(),
      isAllergenLabelled,
      isCleanPackaged,
      packagingCondition: packagingCondition || undefined,
      bestBeforeTimestamp: bestBeforeDate ? new Date(`${bestBeforeDate}T23:59:59`).toISOString() : undefined,
    });
  }, [
    foodCategory,
    storageCondition,
    temperatureInput,
    temperatureUnit,
    prepTimeLocal,
    isAllergenLabelled,
    isCleanPackaged,
    packagingCondition,
    bestBeforeDate,
  ]);

  const handleCancelClick = () => {
    if (isDirty) {
      setShowDiscardModal(true);
      return;
    }
    onCancel();
  };

  const validateAndSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const nextErrors: FieldErrors = {};
    const now = new Date();

    if (isSupabaseMode && !user.verified) {
      setErrors({
        service:
          'Account verification pending: Administrator verification is required before posting or editing food donations.',
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (!foodName.trim() || foodName.trim().length < 2) {
      nextErrors.foodName = 'Enter a food name (at least 2 characters) so NGOs know what is being donated.';
    }

    const qtyNum = Number(quantityKg);
    if (quantityKg.trim() === '' || isNaN(qtyNum) || qtyNum <= 0) {
      nextErrors.quantityKg = 'Enter a quantity greater than 0 kg.';
    } else if (qtyNum > 1000) {
      nextErrors.quantityKg = 'Single listings cannot exceed 1,000 kg.';
    }

    if (!storageCondition) {
      nextErrors.storageCondition = 'Select how this food is currently stored.';
    }

    if (!packagingCondition) {
      nextErrors.packagingCondition = 'Select the packaging condition.';
    }

    if (requiresTemperature && temperatureInput.trim() === '') {
      nextErrors.temperature = 'Enter a temperature reading for this food and storage condition.';
    } else if (temperatureInput.trim() !== '' && isNaN(Number(temperatureInput))) {
      nextErrors.temperature = 'Enter a valid numeric temperature.';
    }

    if (!prepTimeLocal) {
      nextErrors.prepTime = 'Enter when the food was prepared or packed.';
    } else {
      const prepDate = new Date(prepTimeLocal);
      if (isNaN(prepDate.getTime())) {
        nextErrors.prepTime = 'Enter a valid preparation date and time.';
      } else if (prepDate > now) {
        nextErrors.prepTime = 'Preparation time cannot be in the future.';
      }
    }

    if (requiresBestBefore && !bestBeforeDate) {
      nextErrors.bestBeforeDate = 'Enter the Best-Before or Use-By date for this category.';
    }

    if (!isAllergenLabelled) {
      nextErrors.isAllergenLabelled = 'Confirm that allergen information is clearly marked.';
    }

    if (!isCleanPackaged) {
      nextErrors.isCleanPackaged = 'Confirm surfaces and containers were sanitized.';
    }

    if (!pickupByLocal) {
      nextErrors.pickupBy = 'Select a Pickup By deadline.';
    } else {
      const pickupEndDate = new Date(pickupByLocal);
      if (isNaN(pickupEndDate.getTime())) {
        nextErrors.pickupBy = 'Enter a valid pickup deadline.';
      } else if (pickupEndDate <= now) {
        nextErrors.pickupBy = 'Pickup deadline must be later than the current time.';
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    const prepIso = new Date(prepTimeLocal).toISOString();
    const pickupStartIso = new Date().toISOString();
    const pickupEndIso = new Date(pickupByLocal).toISOString();
    const tempNumber = temperatureInput.trim() !== '' ? Number(temperatureInput) : undefined;
    const bestBeforeIso =
      showsBestBefore && bestBeforeDate ? new Date(`${bestBeforeDate}T23:59:59`).toISOString() : undefined;

    const cleanPackagedFlag =
      packagingCondition === 'food_grade_sealed' || packagingCondition === 'covered_clean';

    const selectedStorage = storageCondition as StorageCondition;
    const selectedPackaging = packagingCondition as PackagingCondition;

    // Enforce safe holding window limit for both creation and editing
    const safetyEvaluation = evaluateFoodSafetyAssessment({
      category: foodCategory,
      storageCondition: selectedStorage,
      temperature: tempNumber,
      temperatureUnit,
      preparationTimestamp: prepIso,
      isAllergenLabelled,
      isCleanPackaged: cleanPackagedFlag,
      packagingCondition: selectedPackaging,
      bestBeforeTimestamp: bestBeforeIso,
    });
    const safeUntilDate = new Date(safetyEvaluation.safeConsumeUntil);
    const pickupEndDate = new Date(pickupByLocal);
    if (!isNaN(safeUntilDate.getTime()) && pickupEndDate > safeUntilDate) {
      const limitStr = safeUntilDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setErrors({
        pickupBy: `Pickup deadline exceeds the safe holding window (ends ${limitStr}). Adjust pickup time or food safety holding conditions.`,
      });
      return;
    }

    const measuredKgVal = measurementType === 'measured' ? qtyNum : undefined;
    const donorEstimatedKgVal =
      measurementType === 'measured' && editingDonation
        ? editingDonation.quantity.donorEstimatedKg
        : qtyNum;

    if (isSupabaseMode) {
      setIsSubmitting(true);
      setErrors({});
      try {
        const provider = await getBackendProviderAsync();

        if (editingDonation) {
          if (!provider.donations.updateAtomic) {
            throw new Error('Donation editing RPC is not configured on backend provider.');
          }
          const updateRes = await provider.donations.updateAtomic(editingDonation.id, {
            foodName: foodName.trim(),
            foodCategory,
            description: description.trim(),
            dietaryTags,
            donorEstimatedKg: donorEstimatedKgVal,
            measuredKg: measuredKgVal,
            storageCondition: selectedStorage,
            temperatureCelsius: tempNumber,
            temperatureUnit,
            preparationTimestamp: prepIso,
            isAllergenLabelled,
            isCleanPackaged: cleanPackagedFlag,
            packagingCondition: selectedPackaging,
            pickupWindowStart: pickupStartIso,
            pickupWindowEnd: pickupEndIso,
            bestBeforeTimestamp: bestBeforeIso,
            specialHandlingNotes: specialNotes.trim() || undefined,
          });

          if (!updateRes.success) {
            const errMsg =
              updateRes.error || 'Could not update donation. Review the food safety details.';
            const fieldUpdates: FieldErrors = { service: errMsg };
            if (errMsg.toLowerCase().includes('pickup') || errMsg.toLowerCase().includes('window')) {
              fieldUpdates.pickupBy = errMsg;
            }
            if (errMsg.toLowerCase().includes('temperature')) {
              fieldUpdates.temperature = errMsg;
            }
            setErrors(fieldUpdates);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }

          const updatedDonation =
            (await provider.donations.findById(editingDonation.id)) || editingDonation;
          onDirtyChange?.(false);
          onShowToast(`Listing updated: "${updatedDonation.foodName}".`, 'success');
          onSuccess(updatedDonation, true);
          return;
        }

        const createRes = await provider.donations.createAtomic({
          foodName: foodName.trim(),
          foodCategory,
          description: description.trim(),
          dietaryTags,
          donorEstimatedKg: donorEstimatedKgVal,
          measuredKg: measuredKgVal,
          storageCondition: selectedStorage,
          temperatureCelsius: tempNumber,
          temperatureUnit,
          preparationTimestamp: prepIso,
          isAllergenLabelled,
          isCleanPackaged: cleanPackagedFlag,
          packagingCondition: selectedPackaging,
          pickupWindowStart: pickupStartIso,
          pickupWindowEnd: pickupEndIso,
          bestBeforeTimestamp: bestBeforeIso,
          specialHandlingNotes: specialNotes.trim() || undefined,
          photoUrl: '/images/hero_food_redistribution_1794331332502.webp',
          clientRequestId: clientRequestIdRef.current,
        });

        if (!createRes.success || !createRes.donationId) {
          const errMsg =
            createRes.error || 'Could not post donation. Review the food safety checks.';
          const fieldUpdates: FieldErrors = { service: errMsg };
          if (errMsg.toLowerCase().includes('pickup') || errMsg.toLowerCase().includes('window')) {
            fieldUpdates.pickupBy = errMsg;
          }
          if (errMsg.toLowerCase().includes('temperature')) {
            fieldUpdates.temperature = errMsg;
          }
          setErrors(fieldUpdates);
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }

        const createdDonation = await provider.donations.findById(createRes.donationId);
        if (!createdDonation) {
          throw new Error('Donation was saved, but its full record could not be loaded.');
        }

        clientRequestIdRef.current = generateClientRequestId();
        onDirtyChange?.(false);
        onShowToast(
          `Donation posted: "${createdDonation.foodName}". Nearby NGOs can now reserve it.`,
          'success'
        );
        onSuccess(createdDonation, false);
      } catch (err) {
        // Keep exact form entries and idempotency key intact so user can safely retry
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to reach FoodBridge servers. Your entered details have been preserved.';
        setErrors({
          service: `${msg} Your form entries have been kept safely—please check your connection and try again.`,
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (editingDonation) {
      const result = donationService.updateDonation(
        editingDonation.id,
        user.id,
        {
          foodName: foodName.trim(),
          foodCategory,
          description: description.trim(),
          dietaryTags,
          donorEstimatedKg: donorEstimatedKgVal,
          measuredKg: measuredKgVal,
          storageCondition: selectedStorage,
          temperatureCelsius: tempNumber,
          temperatureUnit,
          packagingCondition: selectedPackaging,
          bestBeforeTimestamp: bestBeforeIso,
          preparationTimestamp: prepIso,
          isCleanPackaged: cleanPackagedFlag,
          isAllergenLabelled,
          pickupWindowStart: pickupStartIso,
          pickupWindowEnd: pickupEndIso,
          specialHandlingNotes: specialNotes.trim() || undefined,
        },
        user.role
      );

      if (result.success && result.donation) {
        onDirtyChange?.(false);
        onShowToast(`Listing updated: "${result.donation.foodName}".`, 'success');
        onSuccess(result.donation, true);
      } else {
        setErrors({ service: result.error || 'Could not update donation. Review the safety details.' });
      }
      return;
    }

    const result = donationService.createDonation({
      donorId: user.id,
      donorName: user.organizationName || user.fullName,
      donorType: (user.organizationType as any) || 'hotel',
      donorAddress: user.address || '',
      donorLat: typeof user.lat === 'number' ? user.lat : 0,
      donorLng: typeof user.lng === 'number' ? user.lng : 0,
      donorContactPhone: user.phone || '',
      foodName: foodName.trim(),
      foodCategory,
      description: description.trim(),
      dietaryTags,
      donorEstimatedKg: qtyNum,
      measuredKg: measuredKgVal,
      storageCondition: selectedStorage,
      temperatureCelsius: tempNumber,
      temperatureUnit,
      packagingCondition: selectedPackaging,
      bestBeforeTimestamp: bestBeforeIso,
      preparationTimestamp: prepIso,
      isCleanPackaged: cleanPackagedFlag,
      isAllergenLabelled,
      pickupWindowStart: pickupStartIso,
      pickupWindowEnd: pickupEndIso,
      specialHandlingNotes: specialNotes.trim() || undefined,
      photoUrl: '/images/hero_food_redistribution_1794331332502.webp',
    });

    if (result.success && result.donation) {
      onDirtyChange?.(false);
      onShowToast(`Donation posted: "${result.donation.foodName}". Nearby NGOs can now reserve it.`, 'success');
      onSuccess(result.donation, false);
    } else {
      const errMsg = result.error || 'Could not post donation. Review the food safety checks.';
      const fieldUpdates: FieldErrors = { service: errMsg };
      if (errMsg.toLowerCase().includes('pickup window')) {
        fieldUpdates.pickupBy = errMsg;
      }
      if (errMsg.toLowerCase().includes('temperature')) {
        fieldUpdates.temperature = errMsg;
      }
      setErrors(fieldUpdates);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const categoryGuide = CATEGORY_GUIDANCE[foodCategory];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6 tab-pane-transition">
      {/* Header */}
      <div className="space-y-3 pb-5 border-b border-[#E2DFD2]">
        <button
          type="button"
          onClick={handleCancelClick}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#647C50] hover:text-[#183D2B] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Back to My Donations</span>
        </button>

        <div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
            {isEditMode ? 'Edit Donation' : 'Donate Food'}
          </h1>
          <p className="text-sm text-[#50544C] mt-1">
            {isEditMode
              ? 'Update your listing details before an NGO reserves this batch.'
              : 'Enter the food, safety, and pickup details to list surplus for nearby NGOs.'}
          </p>
        </div>
      </div>

      {/* Top Service-Level Safety or Submission Rejection Banner */}
      {errors.service && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm flex items-start gap-2.5"
        >
          <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Unable to publish donation</p>
            <p className="text-xs leading-relaxed">{errors.service}</p>
          </div>
        </div>
      )}

      <form onSubmit={validateAndSubmit} noValidate className="bg-white border border-[#E2DFD2] rounded-xl p-5 sm:p-8 space-y-8">
        {/* ============================================================
            SECTION 1: FOOD DETAILS
            ============================================================ */}
        <section aria-labelledby="section-food-details" className="space-y-5">
          <div>
            <h2 id="section-food-details" className="font-editorial text-xl font-bold text-[#183D2B]">
              1. Food Details
            </h2>
            <p className="text-xs text-[#50544C] mt-0.5">
              Describe what food is available and how much can be collected.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="donor-food-name" className="block text-xs font-semibold text-[#252923] mb-1.5">
                Food name <span className="text-[#C77A54]">*</span>
              </label>
              <input
                id="donor-food-name"
                type="text"
                placeholder="e.g. Steamed Rice & Mixed Vegetable Curry"
                value={foodName}
                onChange={(e) => {
                  setFoodName(e.target.value);
                  if (errors.foodName) setErrors((p) => ({ ...p, foodName: undefined }));
                }}
                aria-invalid={Boolean(errors.foodName)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              />
              {errors.foodName && (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.foodName}</p>
              )}
            </div>

            <div>
              <div className="min-h-[26px] flex items-center mb-1.5">
                <label htmlFor="donor-food-category" className="block text-xs font-semibold text-[#252923]">
                  Food category <span className="text-[#C77A54]">*</span>
                </label>
              </div>
              <select
                id="donor-food-category"
                value={foodCategory}
                onChange={(e) => handleCategoryChange(e.target.value as FoodCategory)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="min-h-[26px] flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
                <label htmlFor="donor-quantity-kg" className="block text-xs font-semibold text-[#252923] whitespace-nowrap">
                  Quantity (kg) <span className="text-[#C77A54]">*</span>
                </label>
                <div
                  role="group"
                  aria-label="Quantity measurement type"
                  className="inline-flex rounded-md border border-[#E2DFD2] bg-[#F7F6F0] p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => handleMeasurementTypeChange('estimated')}
                    aria-pressed={measurementType === 'estimated'}
                    className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                      measurementType === 'estimated'
                        ? 'bg-[#183D2B] text-white font-semibold'
                        : 'text-[#50544C] hover:text-[#183D2B]'
                    }`}
                  >
                    Estimated
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMeasurementTypeChange('measured')}
                    aria-pressed={measurementType === 'measured'}
                    className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                      measurementType === 'measured'
                        ? 'bg-[#183D2B] text-white font-semibold'
                        : 'text-[#50544C] hover:text-[#183D2B]'
                    }`}
                  >
                    Weighed
                  </button>
                </div>
              </div>
              <input
                id="donor-quantity-kg"
                type="number"
                min="0.01"
                max="1000"
                step="0.01"
                placeholder="e.g. 20"
                value={quantityKg}
                onChange={(e) => {
                  setQuantityKg(e.target.value);
                  if (errors.quantityKg) setErrors((p) => ({ ...p, quantityKg: undefined }));
                }}
                aria-invalid={Boolean(errors.quantityKg)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none font-mono"
              />
              {errors.quantityKg ? (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.quantityKg}</p>
              ) : (
                <p className="mt-1 text-xs text-[#647C50]">
                  {estimatedMeals !== null
                    ? `Estimated meals: ~${estimatedMeals} portions (350 g per meal)`
                    : 'Enter weight in kilograms to calculate estimated meal portions.'}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <p className="block text-xs font-semibold text-[#252923] mb-2">
                Dietary labels (select only if confirmed)
              </p>
              <div className="flex flex-wrap gap-2">
                {DIETARY_OPTIONS.map((tag) => {
                  const selected = dietaryTags.includes(tag.value);
                  return (
                    <button
                      key={tag.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleDietaryTag(tag.value)}
                      className={`min-h-[38px] px-3 py-1.5 text-xs rounded-lg border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#183D2B] text-white border-[#183D2B] font-semibold'
                          : 'bg-[#F7F6F0] text-[#50544C] border-[#E2DFD2] hover:border-[#647C50]'
                      }`}
                    >
                      {tag.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="donor-food-description" className="block text-xs font-semibold text-[#252923] mb-1.5">
                Description, ingredients &amp; allergens
              </label>
              <textarea
                id="donor-food-description"
                rows={3}
                placeholder="List key ingredients and potential allergens (such as dairy, nuts, soy, or gluten)."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              />
            </div>
          </div>
        </section>

        {/* ============================================================
            SECTION 2: FOOD SAFETY
            ============================================================ */}
        <section aria-labelledby="section-food-safety" className="pt-8 border-t border-[#E2DFD2] space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
            <div>
              <h2 id="section-food-safety" className="font-editorial text-xl font-bold text-[#183D2B]">
                2. Food Safety
              </h2>
              <p className="text-xs text-[#50544C] mt-0.5">
                Record actual storage, temperature, and preparation readings for this batch.
              </p>
            </div>
            <span className="text-[11px] text-[#647C50]">
              Automated check only — not an official safety certificate
            </span>
          </div>

          {/* Category-Specific Safety Guidance */}
          <div className="p-3.5 rounded-lg bg-[#E8EDE2] border border-[#D3DECD] flex items-start gap-2.5 text-xs text-[#252923]">
            <ShieldCheck className="w-4 h-4 text-[#183D2B] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold text-[#183D2B]">{categoryGuide.title}</p>
              <p className="text-[#50544C] leading-relaxed">{categoryGuide.text}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="min-h-[26px] flex items-center mb-1.5">
                <label htmlFor="donor-storage-condition" className="block text-xs font-semibold text-[#252923]">
                  Storage condition <span className="text-[#C77A54]">*</span>
                </label>
              </div>
              <select
                id="donor-storage-condition"
                value={storageCondition}
                onChange={(e) => {
                  setStorageCondition(e.target.value as StorageCondition | '');
                  setErrors((p) => ({
                    ...p,
                    storageCondition: undefined,
                    temperature: undefined,
                    service: undefined,
                  }));
                }}
                aria-invalid={Boolean(errors.storageCondition)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              >
                <option value="">Select storage condition</option>
                {storageOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {errors.storageCondition && (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.storageCondition}</p>
              )}
            </div>

            <div>
              <div className="min-h-[26px] flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="donor-temperature" className="block text-xs font-semibold text-[#252923] whitespace-nowrap">
                  Current temperature {requiresTemperature ? <span className="text-[#C77A54]">*</span> : '(Optional)'}
                </label>
                <div
                  role="group"
                  aria-label="Temperature unit"
                  className="inline-flex rounded-md border border-[#E2DFD2] bg-[#F7F6F0] p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => handleUnitSwitch('celsius')}
                    aria-pressed={temperatureUnit === 'celsius'}
                    className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                      temperatureUnit === 'celsius'
                        ? 'bg-[#183D2B] text-white font-semibold'
                        : 'text-[#50544C] hover:text-[#183D2B]'
                    }`}
                  >
                    °C
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUnitSwitch('fahrenheit')}
                    aria-pressed={temperatureUnit === 'fahrenheit'}
                    className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                      temperatureUnit === 'fahrenheit'
                        ? 'bg-[#183D2B] text-white font-semibold'
                        : 'text-[#50544C] hover:text-[#183D2B]'
                    }`}
                  >
                    °F
                  </button>
                </div>
              </div>
              <input
                id="donor-temperature"
                type="number"
                step="0.5"
                placeholder={temperatureUnit === 'celsius' ? 'Enter measured °C' : 'Enter measured °F'}
                value={temperatureInput}
                onChange={(e) => {
                  setTemperatureInput(e.target.value);
                  if (errors.temperature) setErrors((p) => ({ ...p, temperature: undefined, service: undefined }));
                }}
                aria-invalid={Boolean(errors.temperature)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none font-mono"
              />
              {errors.temperature && (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.temperature}</p>
              )}
            </div>

            <div>
              <label htmlFor="donor-prep-time" className="block text-xs font-semibold text-[#252923] mb-1.5">
                Preparation time <span className="text-[#C77A54]">*</span>
              </label>
              <input
                id="donor-prep-time"
                type="datetime-local"
                value={prepTimeLocal}
                onChange={(e) => {
                  setPrepTimeLocal(e.target.value);
                  if (errors.prepTime) setErrors((p) => ({ ...p, prepTime: undefined, service: undefined }));
                }}
                aria-invalid={Boolean(errors.prepTime)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              />
              {errors.prepTime ? (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.prepTime}</p>
              ) : (
                <p className="mt-1 text-xs text-[#50544C]">
                  When cooking finished or items were packed.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="donor-packaging" className="block text-xs font-semibold text-[#252923] mb-1.5">
                Packaging condition <span className="text-[#C77A54]">*</span>
              </label>
              <select
                id="donor-packaging"
                value={packagingCondition}
                onChange={(e) => {
                  setPackagingCondition(e.target.value as PackagingCondition | '');
                  if (errors.packagingCondition || errors.service) {
                    setErrors((p) => ({ ...p, packagingCondition: undefined, service: undefined }));
                  }
                }}
                aria-invalid={Boolean(errors.packagingCondition)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              >
                <option value="">Select packaging condition</option>
                {PACKAGING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {errors.packagingCondition && (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.packagingCondition}</p>
              )}
            </div>

            {showsBestBefore && (
              <div>
                <label htmlFor="donor-best-before" className="block text-xs font-semibold text-[#252923] mb-1.5">
                  Best-before date {requiresBestBefore ? <span className="text-[#C77A54]">*</span> : '(Optional)'}
                </label>
                <input
                  id="donor-best-before"
                  type="date"
                  value={bestBeforeDate}
                  onChange={(e) => {
                    setBestBeforeDate(e.target.value);
                    if (errors.bestBeforeDate) setErrors((p) => ({ ...p, bestBeforeDate: undefined }));
                  }}
                  aria-invalid={Boolean(errors.bestBeforeDate)}
                  className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
                />
                {errors.bestBeforeDate && (
                  <p className="mt-1 text-xs text-red-700 font-medium">{errors.bestBeforeDate}</p>
                )}
              </div>
            )}
          </div>

          {/* Live Decision-Support Warning / Rejection Preview */}
          {safetyPreview && safetyPreview.assessmentOutcome === 'REJECTED' && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-semibold">Safety condition check did not pass</p>
                <p>{safetyPreview.assessmentReasons[safetyPreview.assessmentReasons.length - 1]}</p>
              </div>
            </div>
          )}

          {safetyPreview && safetyPreview.assessmentOutcome !== 'REJECTED' && safetyPreview.warnings.length > 0 && (
            <div className="p-3.5 rounded-lg bg-[#C77A54]/10 border border-[#C77A54]/30 text-xs text-[#252923] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
              <span>{safetyPreview.warnings[0]}</span>
            </div>
          )}

          {/* Mandatory Safety Confirmations */}
          <div className="space-y-3 pt-1">
            <div>
              <label className="flex items-start gap-3 text-xs sm:text-sm text-[#252923] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isAllergenLabelled}
                  onChange={(e) => {
                    setIsAllergenLabelled(e.target.checked);
                    if (errors.isAllergenLabelled) setErrors((p) => ({ ...p, isAllergenLabelled: undefined }));
                  }}
                  aria-invalid={Boolean(errors.isAllergenLabelled)}
                  className="mt-0.5 w-4 h-4 rounded border-[#E2DFD2] text-[#183D2B] focus:ring-[#183D2B] shrink-0"
                />
                <span>I confirm allergen information and labels are clearly marked on the containers.</span>
              </label>
              {errors.isAllergenLabelled && (
                <p className="mt-1 ml-7 text-xs text-red-700 font-medium">{errors.isAllergenLabelled}</p>
              )}
            </div>

            <div>
              <label className="flex items-start gap-3 text-xs sm:text-sm text-[#252923] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isCleanPackaged}
                  onChange={(e) => {
                    setIsCleanPackaged(e.target.checked);
                    if (errors.isCleanPackaged) setErrors((p) => ({ ...p, isCleanPackaged: undefined }));
                  }}
                  aria-invalid={Boolean(errors.isCleanPackaged)}
                  className="mt-0.5 w-4 h-4 rounded border-[#E2DFD2] text-[#183D2B] focus:ring-[#183D2B] shrink-0"
                />
                <span>I confirm prep surfaces were sanitized and food is packed in clean containers.</span>
              </label>
              {errors.isCleanPackaged && (
                <p className="mt-1 ml-7 text-xs text-red-700 font-medium">{errors.isCleanPackaged}</p>
              )}
            </div>
          </div>
        </section>

        {/* ============================================================
            SECTION 3: PICKUP DETAILS
            ============================================================ */}
        <section aria-labelledby="section-pickup-details" className="pt-8 border-t border-[#E2DFD2] space-y-5">
          <div>
            <h2 id="section-pickup-details" className="font-editorial text-xl font-bold text-[#183D2B]">
              3. Pickup Details
            </h2>
            <p className="text-xs text-[#50544C] mt-0.5">
              Confirm where NGOs or volunteers should collect the food and by when.
            </p>
          </div>

          {/* Registered Address */}
          <div className="p-3.5 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] flex items-start gap-2.5 text-xs">
            <MapPin className="w-4 h-4 text-[#183D2B] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold text-[#183D2B]">Registered Pickup Address</p>
              <p className="text-[#252923]">{user.address || 'Address not set on profile'}</p>
              {user.phone && <p className="text-[#50544C]">Contact: {user.phone}</p>}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="donor-pickup-by" className="block text-xs font-semibold text-[#252923] mb-1.5">
                Pickup by <span className="text-[#C77A54]">*</span>
              </label>
              <input
                id="donor-pickup-by"
                type="datetime-local"
                value={pickupByLocal}
                onChange={(e) => {
                  setPickupByLocal(e.target.value);
                  if (errors.pickupBy) setErrors((p) => ({ ...p, pickupBy: undefined, service: undefined }));
                }}
                aria-invalid={Boolean(errors.pickupBy)}
                className="w-full min-h-[44px] px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              />
              {errors.pickupBy ? (
                <p className="mt-1 text-xs text-red-700 font-medium">{errors.pickupBy}</p>
              ) : safetyPreview ? (
                <p className="mt-1 text-xs text-[#647C50] flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Safe window ends by{' '}
                    {new Date(safetyPreview.safeConsumeUntil).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    ({new Date(safetyPreview.safeConsumeUntil).toLocaleDateString([], { month: 'short', day: 'numeric' })})
                  </span>
                </p>
              ) : (
                <p className="mt-1 text-xs text-[#50544C]">
                  Deadline must be within the food&apos;s safe holding period.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="donor-special-notes" className="block text-xs font-semibold text-[#252923] mb-1.5">
                Pickup instructions (Optional)
              </label>
              <textarea
                id="donor-special-notes"
                rows={2}
                placeholder="e.g. Service entrance gate, ask for kitchen supervisor"
                value={specialNotes}
                onChange={(e) => setSpecialNotes(e.target.value)}
                className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg focus:border-[#183D2B] focus:bg-white focus:outline-none"
              />
            </div>
          </div>
        </section>

        {/* Actions */}
        <div className="pt-6 border-t border-[#E2DFD2] flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-3">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleCancelClick}
            className="min-h-[44px] px-5 py-2.5 text-sm font-semibold text-[#50544C] hover:text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#F7F6F0] rounded-lg cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="min-h-[44px] px-6 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isSubmitting
              ? isEditMode
                ? 'Saving Changes...'
                : 'Posting Donation...'
              : isEditMode
              ? 'Save Changes'
              : 'Post Donation'}
          </button>
        </div>
      </form>

      {/* Unsaved Changes Confirmation Modal */}
      {showDiscardModal && (
        <AccessibleModal
          isOpen={showDiscardModal}
          onClose={() => setShowDiscardModal(false)}
          aria-labelledby="discard-changes-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] p-5 sm:p-6 space-y-4">
            <h3 id="discard-changes-title" className="font-editorial text-xl font-bold text-[#183D2B]">
              Discard unsaved changes?
            </h3>
            <p className="text-sm text-[#50544C] leading-relaxed">
              You have entered information on this form. Leaving now will discard your changes.
            </p>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowDiscardModal(false)}
                className="min-h-[44px] px-4 py-2 text-sm font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDiscardModal(false);
                  onDirtyChange?.(false);
                  onCancel();
                }}
                className="min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-red-800 hover:bg-red-900 rounded-lg cursor-pointer"
              >
                Discard Changes
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}
    </div>
  );
};
