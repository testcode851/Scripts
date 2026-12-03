/** Annotations apply to the image that was active when the import started. */
export function annotationImportProblem(imageState, importedSize, targetImage = imageState.image) {
  const image = imageState.image;
  if (imageState.imageLoadStatus === "loading") {
    return "Wait for the image to finish loading before importing annotations.";
  }
  if (image !== targetImage) {
    return "The current image changed. Import the annotations again for the matching image.";
  }
  if (image && importedSize && (image.width !== importedSize.width || image.height !== importedSize.height)) {
    return "The annotation dimensions do not match the loaded image. Load the matching image before importing these annotations.";
  }
  return null;
}
