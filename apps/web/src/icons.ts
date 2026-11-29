/** Names follow the 40 cells in design/icon-sheet-v5.png, row by row. */
export const sheetIconNames = [
  'gallery',
  'actions',
  'adjustments',
  'selection',
  'transform',
  'undo',
  'redo',
  'eyedropper',
  'brush',
  'smudge',
  'eraser',
  'fill',
  'gradient',
  'quickshape',
  'symmetry',
  'perspectiveGuide',
  'brushLibrary',
  'brushStudio',
  'brushSize',
  'opacity',
  'pressureCurve',
  'stabilizer',
  'color',
  'palette',
  'layers',
  'addLayer',
  'layerGroup',
  'visible',
  'hidden',
  'lock',
  'alphaLock',
  'clippingMask',
  'layerMask',
  'mergeDown',
  'duplicate',
  'delete',
  'export',
  'sync',
  'connectors',
  'aiRefine',
] as const;

/** GPT Image selection extension, sliced from design/icon-sheet-selection.png. */
export const selectionIconNames = [
  'selectionLasso',
  'selectionRectangle',
  'selectionEllipse',
  'selectionReplace',
  'selectionAdd',
  'selectionSubtract',
  'selectionInvert',
  'selectionClear',
] as const;

export type IconName =
  | (typeof sheetIconNames)[number]
  | (typeof selectionIconNames)[number]
  | 'mailbox'
  | 'textToImage'
  | 'promptEnhance'
  | 'promptRefine'
  | 'imageEdit'
  | 'chevron'
  | 'close';
