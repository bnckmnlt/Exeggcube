import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}
globalThis.__UI_SDK_STRICT__ = true;

HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
Element.prototype.getAnimations = () => [];
Element.prototype.scrollIntoView = function () {};
Element.prototype.checkVisibility = () => true;
Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
document.elementFromPoint = () => null;
document.elementsFromPoint = () => [];
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

if (!document.head.querySelector("style[data-ui-sdk-test-popover]")) {
  const style = document.createElement("style");
  style.dataset.uiSdkTestPopover = "true";
  style.textContent = "[popover] { display: block !important }";
  document.head.append(style);
}

// jsdom's CSSOM parser predates CSS `@layer` and emits noisy jsdomError events on @ui-sdk style tags.
const isLayerCssParseError = (value: unknown): boolean =>
  String((value as { message?: string } | null)?.message ?? value).includes(
    "Could not parse CSS stylesheet"
  );

type JsdomVirtualConsole = {
  listeners: (event: string) => Array<(...args: unknown[]) => void>;
  removeAllListeners: (event: string) => void;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
};

const vc = (window as unknown as { _virtualConsole?: JsdomVirtualConsole })._virtualConsole;
if (vc && typeof vc.listeners === "function") {
  const existing = vc.listeners("jsdomError");
  vc.removeAllListeners("jsdomError");
  vc.on("jsdomError", (err: unknown, ...rest: unknown[]) => {
    if (isLayerCssParseError(err)) return;
    for (const fn of existing) {
      fn(err, ...rest);
    }
  });
}

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  if (args.some(isLayerCssParseError)) return;
  origConsoleError(...args);
};

afterEach(cleanup);
