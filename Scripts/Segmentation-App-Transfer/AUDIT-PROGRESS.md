# Annotation app audit fixes

Branch `codex/annotation-audit-fixes`. The issue numbers refer to the 16-item code audit. Checks use the app's own test directory and generated image fixtures. The DIW width extraction benchmark folder is excluded.

| Group | Issues | Scope | Status |
| --- | --- | --- | --- |
| 1 | 1, 2 | Project-owned cleanup and annotation import during an image load | Passed |
| 2 | 3, 4 | Ellipse round trips and filled polygon geometry | Passed |
| 3 | 5, 6, 7, 9, 10 | Storage validation and errors, analysis bundles, manifest updates, batch export | Passed |
| 4 | 8, 11, 12, 13, 14, 15, 16 | Image installation and analysis, binary validation, UI duplication, native image types and geometry helpers | Passed |

## Verification

Each group gets an independent local commit after its checks. The final image checks use generated inputs because representative instrument TIFFs and an existing annotated PNG project were unavailable on this computer.

- Baseline: all 6 existing tests passed. In a disposable project the original cleanup deleted an unrelated PNG. An import during an image load also failed its new regression checks.
- Chrome mask baseline on an 18 × 18 canvas: a 10 × 10 square and the same square traced twice each gave 100 white pixels with identical RGBA bytes. A bowtie inside the same bounds gave 50 white pixels. Before the fix, the corresponding COCO areas were 100, 200, and 0.
- Group 1: 12/12 tests passed and 109 JavaScript modules parsed. Verified abandoned-upload cleanup, preservation of unrelated files, current and legacy PNG bytes after reopening, and import protection across decoding and delayed JSON reads.
- Group 2: 19/19 tests passed and 111 JavaScript modules parsed. A collapsed ellipse and neighboring polygon reopened together. Chrome reproduced all three baseline RGBA checksums exactly and passed 24/24 selection checks at different zoom and pan settings. Corrected COCO areas were 100, 100, and 50.
- Group 3: 41/41 tests passed and 120 JavaScript modules parsed. Confirmed rejection of invalid batch metadata before upload, distinct retrieval/integrity failures, concurrent manifest updates and retries, version-1 bundle round trips and size limits, and one batch-export preparation across review and download.
- Group 4: 52/52 tests passed with Chrome enabled and no skips. TIFF16, PNG16, PNG8, indexed BMP8, and BMP24 retained their original bytes through project storage, batch ZIP, and embedded JSON. Outlines, calibration, and mask pixels matched. Native black/white levels returned after reopening the project. Both 16-bit formats preserved all 1,280 known sample values and snapped to a 12-count edge in the noisy fixture. An isolated bright pixel on flat ground produced no displacement. Separate Python adapter checks exercised binary masks, figure inputs, and invalid input handling.

## Completed findings

| # | Change |
| --- | --- |
| 1 | Cleanup verifies an app-owned upload receipt before removing abandoned originals. Legacy PNG paths still open. |
| 2 | Annotation-only JSON is bound to the selected image throughout the file read and document replacement. |
| 3 | Editing, LLNL files, snapshots, and quality checks accept finite, nonnegative ellipse radii. |
| 4 | COCO area and Canvas hit testing use the same sampled outline and fill rule as masks. |
| 5 | Browser and server use the same project metadata rules, including on staged and session-only saves. |
| 6 | Analysis ZIP export and import share the version-1 format rules and limits. |
| 7 | Original-image retrieval preserves transport errors and distinguishes a fingerprint mismatch. |
| 8 | Ordinary opens, embedded images, and restored projects use one image installation step. |
| 9 | Project revision checks, locking, and manifest publication run together behind the storage API. |
| 10 | Batch export prepares the annotations and quality warnings once. |
| 11 | The cache derives 8-bit equalization and analysis on demand and reuses luminance. |
| 12 | PNG header and CRC checks are shared. Mask and figure size limits remain specific to their use. |
| 13 | The project and analytics views use the existing listener cleanup utility. |
| 14 | Live and saved tables share column definitions and rendering. CSV retains its order and precision. |
| 15 | Toolbar and keyboard use one drawing-tool transition, with explicit toolbar toggle behavior. |
| 16 | Geometry uses common point predicates. The native raster and snapping contracts document sample types and units. |

## Rerun on Windows

From the app folder, run the following in PowerShell to include the browser workflow:

```powershell
$env:ANNOTATION_TEST_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd test
```

Without the browser variable, the portable checks run and the browser workflow is skipped. The checks never invoke the Width Analytics engine. Tracing on a representative instrument TIFF and comparing measured strand widths on a real batch remain field acceptance checks.
