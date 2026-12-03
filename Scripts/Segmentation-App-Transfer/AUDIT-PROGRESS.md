# Annotation app audit fixes

Branch `codex/annotation-audit-fixes`. The issue numbers refer to the 16-item code audit. Checks use the app's own test directory and generated image fixtures. The DIW width extraction benchmark folder is excluded.

| Group | Issues | Scope | Status |
| --- | --- | --- | --- |
| 1 | 1, 2 | Project-owned cleanup and annotation import during an image load | Passed |
| 2 | 3, 4 | Ellipse round trips and filled polygon geometry | Passed |
| 3 | 5, 6, 7, 9, 10 | Storage validation and errors, analysis bundles, manifest updates, batch export | Passed |
| 4 | 8, 11, 12, 13, 14, 15, 16 | Image installation and analysis, binary validation, UI duplication, native image types and geometry helpers | In progress |

## Verification

Each group gets an independent local commit after its checks. The final image checks use generated inputs because representative instrument TIFFs and an existing annotated PNG project were unavailable on this computer.

- Baseline: all 6 existing tests passed. In a disposable project the original cleanup deleted an unrelated PNG. An import during an image load also failed its new regression checks.
- Chrome mask baseline on an 18 × 18 canvas: a 10 × 10 square and the same square traced twice each gave 100 white pixels with identical RGBA bytes. A bowtie inside the same bounds gave 50 white pixels. Before the fix, the corresponding COCO areas were 100, 200, and 0.
- Group 1: 12/12 tests passed and 109 JavaScript modules parsed. Verified abandoned-upload cleanup, preservation of unrelated files, current and legacy PNG bytes after reopening, and import protection across decoding and delayed JSON reads.
- Group 2: 19/19 tests passed and 111 JavaScript modules parsed. A collapsed ellipse and neighboring polygon reopened together. Chrome reproduced all three baseline RGBA checksums exactly and passed 24/24 selection checks at different zoom and pan settings. Corrected COCO areas were 100, 100, and 50.
- Group 3: 41/41 tests passed and 120 JavaScript modules parsed. Confirmed rejection of invalid batch metadata before upload, distinct retrieval/integrity failures, concurrent manifest updates and retries, version-1 bundle round trips and size limits, and one batch-export preparation across review and download.
