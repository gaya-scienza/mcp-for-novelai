import { useEffect, useState } from 'react';
import { useAppStore } from '../store';
import { useGenerationSource } from './scope';
import { adaptiveNAIImageSize } from '../nai-dimensions';
import type { AnlasQuoteFeature, AnlasQuoteResult, PreciseReferenceType } from '../types';
import { enhanceI2I, type EnhanceRequest } from '../workspace/generation-postprocess';

/** Reprice only billing inputs, never on an edit to the manuscript text. */
export function useAnlasQuote(feature: AnlasQuoteFeature, enhance?: EnhanceRequest, disabled = false) {
  const account = useAppStore((state) => state.account);
  const params = useAppStore((state) => feature === "inpaint" && state.inpaintRecipe ? state.inpaintRecipe : state.params);
  const batchCount = useAppStore((state) => state.batchCount);
  const i2iParams = useAppStore((state) => state.i2iParams);
  const i2iSizeMode = useAppStore((state) => state.i2iSizeMode);
  const inpaintStrength = useAppStore((state) => state.inpaintStrength);
  const inpaintModel = useAppStore((state) => state.inpaintModel);
  const inpaintMask = useAppStore((state) => state.inpaintMask);
  const upscaleScale = useAppStore((state) => state.upscaleScale);
  const directorTool = useAppStore((state) => state.directorTool);
  const workbenchImage = useGenerationSource(enhance ? 'enhance' : feature === 'generate' ? 't2i' : feature);
  const vibes = useAppStore((state) => state.vibeImages);
  // The types too: a model that has no Outfit references skips them, and they are not charged.
  const preciseTypes = useAppStore((state) => state.preciseReferences.map((reference) => reference.type).join("|"));
  const [result, setResult] = useState<{ key: string; quote: AnlasQuoteResult | null }>();
  const enabled = !disabled && account.hasToken && (feature === 'generate' || !!workbenchImage);
  const balance = account.anlasBalance;
  const quoteKey = JSON.stringify({
    feature,
    model: params.model,
    effort: params.effort ?? "high",
    enhance,
    width: params.width,
    height: params.height,
    steps: params.steps,
    smea: params.smea,
    smeaDyn: params.smeaDyn,
    batchCount,
    strength: i2iParams.strength,
    i2iSizeMode,
    inpaintStrength,
    inpaintModel,
    hasMask: Boolean(inpaintMask),
    upscaleScale,
    directorTool,
    workbenchPath: workbenchImage?.filePath ?? "",
    workbenchWidth: workbenchImage?.width ?? 0,
    workbenchHeight: workbenchImage?.height ?? 0,
    vibes: vibes.map(({ id, infoExtracted }) => [id, infoExtracted]),
    preciseTypes,
    hasToken: account.hasToken,
    tierLevel: account.tierLevel,
    active: account.hasActiveSubscription,
    balance,
  });

  useEffect(() => {
    let cancelled = false;
    if (!enabled) return;
    const done = (quote: AnlasQuoteResult | null) => {
      if (!cancelled) setResult({ key: quoteKey, quote });
    };
    const timer = window.setTimeout(() => {
      const quoteSize = enhance ? { width: enhance.width, height: enhance.height } : feature === "inpaint" && workbenchImage
        ? { width: workbenchImage.width, height: workbenchImage.height }
        : feature === "i2i" && i2iSizeMode === "adaptive" && workbenchImage
          ? adaptiveNAIImageSize(workbenchImage.width, workbenchImage.height, params)
          : { width: params.width, height: params.height };
      const quoteParams = {
        ...params,
        ...quoteSize,
        stylePrompt: "",
        positivePrompt: "quote",
        negativePrompt: "",
      };
      if (enhance) delete quoteParams.effort;
      const extras = {
        vibeImages: vibes.map(({ base64, infoExtracted, strength }) => ({ base64, infoExtracted, strength })),
        charCaptions: [],
        preciseReferences: (preciseTypes ? preciseTypes.split("|") : []).map((type) => ({
          base64: "",
          type: type as PreciseReferenceType,
          strength: 1,
          fidelity: 1,
        })),
      };
      void window.naiDesktop
        .quoteAnlas({
          feature,
          params: quoteParams,
          extras,
          batchCount: feature === "generate" || feature === "i2i" ? batchCount : 1,
          i2iParams: enhance ? enhanceI2I(enhance, i2iParams.extraNoiseSeed) : i2iParams,
          inpaintStrength,
          inpaintNoise: 0,
          inpaintModel,
          maskBase64: inpaintMask,
          upscaleScale,
          directorTool,
          image: workbenchImage
            ? { width: workbenchImage.width, height: workbenchImage.height }
            : null,
          account,
        })
        .then(done, () => done(null));
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [quoteKey, enabled]);

  // Never report the previous source, size or count during debounce or a disabled state.
  const current = result?.key === quoteKey;
  return { quote: enabled && current ? result.quote : null, loading: enabled && !current };
}
