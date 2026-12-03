import { DEFAULT_IMAGE_DISPLAY } from "../config/settings.js";

export function createImageCache({
  imageState,
  settingsState,
  imageProcessing,
}) {
  const previews = new WeakMap();
  // Keep only original luminance after equalization, not another RGBA copy of a large raster.
  const originalGray = new WeakMap();

  function getActiveImageSource() {
    const native = imageState.native;
    if (native) {
      const { blackLevel, whiteLevel, imageContrast, sourceEnhancement } = settingsState;
      if (blackLevel === 0 && whiteLevel === 65535 && imageContrast === 100 && sourceEnhancement === "none") {
        return imageState.image;
      }
      const key = [blackLevel, whiteLevel, imageContrast, sourceEnhancement].join("/");
      let preview = previews.get(native);
      if (!preview) {
        preview = {};
        previews.set(native, preview);
      }
      if (preview.key !== key) {
        imageProcessing.buildNativeCanvas(native, settingsState, preview);
        preview.key = key;
      }
      return preview.canvas;
    }
    const image = imageState.image;
    if (!image || settingsState.sourceEnhancement !== "hist-eq") return image;
    if (!imageState.equalizedImage) {
      const raster = imageProcessing.readByteRaster(image, imageState.imageAnalysisOriginal?.gray ?? originalGray.get(image));
      if (raster) {
        imageState.equalizedImage = imageProcessing.buildHistogramEqualizedCanvas(image, raster);
        originalGray.set(image, raster.gray);
      }
    }
    return imageState.equalizedImage || image;
  }

  function getActiveAnalysis() {
    const image = imageState.image;
    if (!image || image.width < 3 || image.height < 3) return null;
    if (imageState.native) {
      imageState.imageAnalysisOriginal ??= imageProcessing.buildNativeAnalysis(imageState.native);
      return imageState.imageAnalysisOriginal;
    }
    const display = getActiveImageSource();
    if (display !== image) {
      imageState.imageAnalysisEqualized ??= imageProcessing.buildImageAnalysisData(display);
      return imageState.imageAnalysisEqualized;
    }
    imageState.imageAnalysisOriginal ??= imageProcessing.buildImageAnalysisData(image, originalGray.get(image));
    return imageState.imageAnalysisOriginal;
  }

  function install({
    image,
    native = null,
    originalFile = null,
    equalizedImage = null,
    originalAnalysis = null,
    equalizedAnalysis = null,
  }) {
    Object.assign(settingsState, DEFAULT_IMAGE_DISPLAY);
    imageState.image = image;
    imageState.originalFile = originalFile;
    imageState.native = native;
    imageState.equalizedImage = equalizedImage;
    imageState.imageAnalysisOriginal = originalAnalysis;
    imageState.imageAnalysisEqualized = equalizedAnalysis;
  }

  return Object.freeze({
    getActiveAnalysis,
    getActiveImageSource,
    install,
  });
}
