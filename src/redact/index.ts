/** Q8 redact: scrubs secrets and personal data from evidence before storage. */
export { defaultRules, loadRules, redactText, redactJson, redactBody, redactConsole, redactNdjson, luhn, isSensitiveKey } from './rules.ts';
export type { RedactRules, PatternRule } from './rules.ts';
export { writeEvidenceFile } from './write.ts';
export { findPiiBoxes, maskScreenshotOptions } from './screenshot.ts';
export type { PageLike, MaskBox } from './screenshot.ts';
