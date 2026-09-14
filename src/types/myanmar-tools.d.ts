// myanmar-tools (Google i18n) ships no typings. Pinned to 1.1.3: the 1.2.0 tarball on npm was
// published without its compiled build_node/ directory and fails at require() time.
declare module "myanmar-tools" {
  export class ZawgyiDetector {
    /** ~1 for Zawgyi, ~0 for Unicode, -Infinity when the text has no Myanmar characters. */
    getZawgyiProbability(text: string): number;
  }
  export class ZawgyiConverter {
    zawgyiToUnicode(text: string): string;
    unicodeToZawgyi(text: string): string;
  }
}
