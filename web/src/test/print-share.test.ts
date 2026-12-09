import { afterEach, describe, expect, it, vi } from 'vitest';
import { iframePrintUnreliable, PAGES, pageCss, printDocumentHtml, printHtml, scopePrintCss } from '@/lib/print';
import { qrSvg } from '@/lib/qr';
import { whatsAppUrl } from '@/lib/share';

afterEach(() => vi.unstubAllGlobals());

describe('print CSS', () => {
  it('sets the exact paper size with @page and turns on exact colour printing', () => {
    const css = pageCss(PAGES.courierLabel);
    expect(css).toContain('@page { size: 210mm 148mm; margin: 0mm; }');
    expect(css).toContain('-webkit-print-color-adjust: exact; print-color-adjust: exact;');
    expect(pageCss(PAGES.requestSlip, 12)).toContain('@page { size: 210mm 297mm; margin: 12mm; }');
  });

  it('wraps the body in a full document and escapes the title', () => {
    const html = printDocumentHtml({ title: 'Label <DSP-0001>', bodyHtml: '<main>x</main>', page: PAGES.courierLabel, css: '.a{}' });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<title>Label &lt;DSP-0001&gt;</title>');
    expect(html).toContain('<body><main>x</main></body>');
    expect(html).toContain('.a{}');
  });
});

describe('printing on phones', () => {
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

  it('prints from the page on Android, iPhone and iPad (which reports as a touch Mac), from an iframe on desktops', () => {
    expect(iframePrintUnreliable({ userAgent: ANDROID, maxTouchPoints: 5 })).toBe(true);
    expect(iframePrintUnreliable({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true);
    expect(iframePrintUnreliable({ userAgent: MAC, maxTouchPoints: 5 })).toBe(true);
    expect(iframePrintUnreliable({ userAgent: MAC, maxTouchPoints: 0 })).toBe(false);
    expect(iframePrintUnreliable({ userAgent: WINDOWS, maxTouchPoints: 0 })).toBe(false);
  });

  it('points the layouts\' html/body rules at the document wrapper', () => {
    expect(scopePrintCss('html, body { width: auto; } table { border-collapse: collapse; }')).toBe('.print-doc, .print-doc { width: auto; } table { border-collapse: collapse; }');
    expect(scopePrintCss('.tbody{} body{x:1}')).toBe('.tbody{} .print-doc{x:1}');
  });

  it('on a phone, puts the document in the page (hidden on screen), prints the window and names the PDF', async () => {
    vi.stubGlobal('navigator', { userAgent: ANDROID, maxTouchPoints: 5 });
    const print = vi.fn();
    vi.stubGlobal('print', print);
    document.title = 'Sample requests · Strandply ERP';
    const done = printHtml({ title: 'REQ-0007', bodyHtml: '<main id="slip">Slip</main>', page: PAGES.requestSlip, marginMm: 12, css: 'html, body { width: auto; }' });
    await vi.waitFor(() => expect(print).toHaveBeenCalled());
    const root = document.getElementById('print-root')!;
    expect(root.shadowRoot!.querySelector('#slip')!.textContent).toBe('Slip');
    expect(root.shadowRoot!.querySelector('style')!.textContent).toContain('.print-doc, .print-doc { width: auto; }');
    const pageStyle = document.getElementById('print-root-style')!.textContent!;
    expect(pageStyle).toContain('@page { size: 210mm 297mm; margin: 12mm; }');
    expect(pageStyle).toContain('body > *:not(#print-root) { display: none !important; }');
    expect(document.title).toBe('REQ-0007');
    window.dispatchEvent(new Event('afterprint'));
    await done;
    expect(document.title).toBe('Sample requests · Strandply ERP');
  });
});

describe('WhatsApp link', () => {
  it('encodes the text, and adds the phone when given', () => {
    const text = '🚚 *Dispatch Update*\nTrack: https://x.example/?a=1&b=2';
    expect(whatsAppUrl(text)).toBe(`https://wa.me/?text=${encodeURIComponent(text)}`);
    expect(whatsAppUrl('hi', '+91 98765-43210')).toBe('https://wa.me/919876543210?text=hi');
  });
});

describe('QR code', () => {
  it('renders SVG locally without any network call', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const xhrSpy = vi.fn();
    vi.stubGlobal('XMLHttpRequest', xhrSpy);
    const svg = await qrSvg('ID:DSP-0001|Party:Used Party|Track:NA|Status:Pending');
    expect(svg).toMatch(/^<svg[\s\S]*<\/svg>\s*$/);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrSpy).not.toHaveBeenCalled();
  });

  it('different payloads give different codes', async () => {
    expect(await qrSvg('ID:DSP-0001|Status:Pending')).not.toBe(await qrSvg('ID:DSP-0001|Status:Delivered'));
  });
});
