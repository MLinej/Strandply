import type { PageSpec } from '@contracts/sampletrack';

/** A5 landscape (courier label), A4 portrait (request slip) and A4 landscape (wide registers), matching the API's page specs. */
export const PAGES = {
  courierLabel: { size: 'A5', orientation: 'landscape', widthMm: 210, heightMm: 148 },
  requestSlip: { size: 'A4', orientation: 'portrait', widthMm: 210, heightMm: 297 },
  register: { size: 'A4', orientation: 'landscape', widthMm: 297, heightMm: 210 },
} satisfies Record<string, PageSpec>;

/**
 * Print CSS for a page: exact paper size via @page (in mm, so the browser doesn't
 * pick a default margin), and exact colour printing so brand colours and fills survive.
 */
export function pageCss(page: PageSpec, marginMm = 0): string {
  return [
    `@page { size: ${page.widthMm}mm ${page.heightMm}mm; margin: ${marginMm}mm; }`,
    `html, body { margin: 0; padding: 0; width: ${page.widthMm}mm; min-height: ${page.heightMm}mm; background: #fff; }`,
    '* { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }',
  ].join('\n');
}

export interface PrintOptions {
  title: string;
  /** Rendered markup for the page body (the layout comes from the design system). */
  bodyHtml: string;
  page: PageSpec;
  marginMm?: number;
  /** Extra CSS for the layout. */
  css?: string;
}

/** Builds the full HTML document that gets printed. Exported so it can be tested without printing. */
export function printDocumentHtml({ title, bodyHtml, page, marginMm = 0, css = '' }: PrintOptions): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${pageCss(page, marginMm)}\n${css}</style></head><body>${bodyHtml}</body></html>`;
}

/**
 * Phone and tablet browsers (Chrome on Android, Safari on iPhone / iPad) ignore print() on an
 * iframe and print the whole app page instead, so there the document is printed from the page itself.
 */
export function iframePrintUnreliable(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean {
  const ua = nav.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return true;
  // iPadOS reports itself as a Mac; a Mac with a touch screen is an iPad.
  return /Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1;
}

/** The print layouts style `html, body`; inside the page they style the document's own wrapper instead. */
export function scopePrintCss(css: string): string {
  return css.replace(/(^|[\s,}])(?:html|body)(?=\s*[,{])/g, '$1.print-doc');
}

/**
 * Prints the document. On a desktop browser through a hidden iframe: no popup window (so popup
 * blockers can't stop it), and the app page keeps its own styles. On phones and tablets from the
 * page itself (see iframePrintUnreliable). Resolves once the print dialog has closed.
 */
export function printHtml(opts: PrintOptions): Promise<void> {
  return iframePrintUnreliable() ? printInPage(opts) : printInFrame(opts);
}

const ROOT_ID = 'print-root';
const STYLE_ID = 'print-root-style';

function removeInPage() {
  document.getElementById(ROOT_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();
}

/** Waits for images (complaint photos) so the dialog doesn't snapshot them half loaded; gives up after 5 s. */
function imagesLoaded(images: HTMLImageElement[]) {
  const pending = images.filter((img) => !img.complete);
  return Promise.race([
    Promise.all(
      pending.map(
        (img) =>
          new Promise((ok) => {
            img.addEventListener('load', ok, { once: true });
            img.addEventListener('error', ok, { once: true });
          }),
      ),
    ),
    new Promise((ok) => setTimeout(ok, 5000)),
  ]);
}

/**
 * Prints from the app page: the document goes in a shadow root (so the app's CSS can't reach it),
 * shown only when printing, and every other part of the page is hidden while printing.
 */
function printInPage({ title, bodyHtml, page, marginMm = 0, css = '' }: PrintOptions): Promise<void> {
  removeInPage();
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = [
    `@page { size: ${page.widthMm}mm ${page.heightMm}mm; margin: ${marginMm}mm; }`,
    `@media screen { #${ROOT_ID} { display: none !important; } }`,
    `@media print { html, body { margin: 0 !important; padding: 0 !important; height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; } body > *:not(#${ROOT_ID}) { display: none !important; } }`,
  ].join('\n');
  const host = document.createElement('div');
  host.id = ROOT_ID;
  const shadow = host.attachShadow({ mode: 'open' });
  const docCss = [
    ':host { all: initial; display: block; }',
    `.print-doc { margin: 0; padding: 0; width: ${page.widthMm}mm; min-height: ${page.heightMm}mm; background: #fff; }`,
    '* { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }',
    scopePrintCss(css),
  ].join('\n');
  shadow.innerHTML = `<style>${docCss}</style><div class="print-doc">${bodyHtml}</div>`;
  document.head.appendChild(style);
  document.body.appendChild(host);

  // The page title names the saved PDF.
  const appTitle = document.title;
  document.title = title;
  return new Promise((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      document.title = appTitle;
      // Some phone browsers report afterprint before the PDF is made, so leave the page a moment.
      setTimeout(removeInPage, 2000);
      resolve();
    };
    window.addEventListener('afterprint', done, { once: true });
    void imagesLoaded([...shadow.querySelectorAll('img')]).then(() =>
      requestAnimationFrame(() => {
        window.print();
        setTimeout(done, 60_000);
      }),
    );
  });
}

function printInFrame(opts: PrintOptions): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(frame);
    const win = frame.contentWindow!;
    // Chrome names a PDF saved from a frame after the main page's title, not the frame's: lend it the document's.
    const appTitle = document.title;
    document.title = opts.title;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      document.title = appTitle;
      frame.remove();
      resolve();
    };
    win.document.open();
    win.document.write(printDocumentHtml(opts));
    win.document.close();
    win.addEventListener('afterprint', done, { once: true });
    // Wait one frame so fonts and layout settle before the dialog opens.
    void imagesLoaded([...win.document.images]).then(() =>
      requestAnimationFrame(() => {
        win.focus();
        win.print();
        // Some browsers never fire afterprint for iframes; clean up anyway.
        setTimeout(done, 60_000);
      }),
    );
  });
}
