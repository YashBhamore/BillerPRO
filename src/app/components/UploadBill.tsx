import React, { useState, useRef, useEffect } from 'react';
import {
  CloudUpload, FolderOpen, Camera, CheckCircle2,
  AlertTriangle, Loader2, ShieldCheck,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useApp, localMonthStr } from '../store';
import {
  matchVendor, parseAmount, toISODate, todayISO, findDuplicate, preCheckDuplicate, quickExtractBillNumber,
  billCut, formatBillDate, vendorNameFor, type DuplicateMatch,
} from '../ledger';
import { toast } from 'sonner';
// Vite bundles the worker and hands back a Worker constructor. Using ?worker
// rather than ?url means we never hand pdf.js a URL to re-fetch: a URL that
// 404s gets the SPA fallback's HTML instead, and the module import then dies
// with "Failed to fetch dynamically imported module".
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker';
// Tesseract fetches its worker script by URL and wraps it in a Blob, so it
// needs a URL rather than a Worker constructor.
import tesseractWorkerUrl from 'tesseract.js/dist/worker.min.js?url';

const hasTouchCamera = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

type Stage = 'upload' | 'extracting' | 'processing' | 'review' | 'duplicate';
type Confidence = 'high' | 'medium' | 'low';

function formatCurrency(val: number) {
  return '₹' + val.toLocaleString('en-IN');
}



// ─────────────────────────────────────────────────────────────────────────────
// STEP 1: LOCAL TEXT EXTRACTION from PDF using PDF.js (no server needed)
// ─────────────────────────────────────────────────────────────────────────────
// Bills arrive from WhatsApp, i.e. from outside — so the PDF parser is a real
// attack surface. pdf.js is bundled from npm rather than pulled from a CDN:
// the old CDN copy was 3.11.174, vulnerable to CVE-2024-4367, where a crafted
// FontMatrix runs arbitrary JavaScript in this page (which would expose the
// user's bills and their Drive token). It also had no subresource integrity,
// so a compromised CDN could have served anything. Bundling fixes both, and
// makes PDF reading work offline.
const MAX_PDF_PAGES = 20;

async function extractTextFromPDF(file: File): Promise<string> {
  // Dynamic import so pdf.js is code-split into its own chunk and only
  // downloaded the first time someone actually opens a PDF.
  const pdfjsLib = await import('pdfjs-dist');

  // workerPort takes a live Worker, so there is no URL to resolve at runtime.
  // One worker per call, terminated in `finally` — pdf.js does not own it, so
  // without that every upload would leak a worker.
  const worker = new PdfWorker();
  pdfjsLib.GlobalWorkerOptions.workerPort = worker;

  const arrayBuffer = await file.arrayBuffer();
  let pdf: any;
  try {
    pdf = await pdfjsLib.getDocument({
      data: arrayBuffer,
      // Defence in depth: the CVE-2024-4367 code path builds a function from
      // font data. Keep it off even on a patched build.
      isEvalSupported: false,
    }).promise;

    // A small compressed PDF can declare thousands of pages; without a cap the
    // loop freezes the phone. Invoices are a page or two.
    const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES);

    let fullText = '';
    for (let i = 1; i <= pageCount; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items.map((item: any) => item.str ?? '').join(' ');
      fullText += pageText + '\n';
    }
    return fullText;
  } finally {
    try { await pdf?.destroy(); } catch { /* already gone */ }
    worker.terminate();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 2: MASK SENSITIVE FIELDS before sending anywhere
// Removes: IFSC codes, bank account numbers, UPI IDs
// ─────────────────────────────────────────────────────────────────────────────
interface MaskResult {
  maskedText: string;
  maskedFields: string[]; // what was found and removed (for user display)
}

function maskSensitiveData(rawText: string): MaskResult {
  let text = rawText;
  const maskedFields: string[] = [];

  // ── IFSC Code: 4 uppercase letters + 0 + 6 alphanumeric chars (e.g. KKBK0002864)
  const ifscRegex = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g;
  const ifscMatches = text.match(ifscRegex) || [];
  if (ifscMatches.length > 0) {
    text = text.replace(ifscRegex, '[IFSC-MASKED]');
    maskedFields.push('IFSC Code');
  }

  // ── Bank Account Number: 9–18 consecutive digits
  // (but NOT amounts like 480.00 or dates like 26022026 — those are short or have dots/slashes)
  // We look for standalone digit strings of length 9-18 NOT adjacent to . / , ₹ Rs
  const acRegex = /(?<![.\\/,₹%])\b(\d{9,18})\b(?![.\\/,₹%])/g;
  const acMatches = text.match(acRegex) || [];
  if (acMatches.length > 0) {
    text = text.replace(acRegex, '[ACCT-MASKED]');
    maskedFields.push('Bank Account Number');
  }

  // ── UPI ID: anything@bankname (e.g. 9998083812@kotak)
  const upiRegex = /[\w.+-]+@[a-zA-Z]+/g;
  // Only mask if it looks like UPI (not an email in the company address)
  const upiMatches = (text.match(upiRegex) || []).filter(u => !u.includes('.com') && !u.includes('.in'));
  if (upiMatches.length > 0) {
    upiMatches.forEach(u => { text = text.replace(u, '[UPI-MASKED]'); });
    maskedFields.push('UPI ID');
  }

  // ── Bank Name standalone (extra safety — mask the value after "Bank Name :")
  text = text.replace(/(Bank\s*Name\s*[:\-]?\s*)([A-Z][A-Za-z\s]+(?:Bank|BANK)[A-Za-z\s]*)/g,
    '$1[BANK-MASKED]');

  return { maskedText: text, maskedFields };
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 3: SEND MASKED TEXT to Claude API for smart extraction
// ─────────────────────────────────────────────────────────────────────────────
// Quick local bill number extraction — runs BEFORE Claude to catch duplicates
// Costs $0, uses simple regex on raw text
// ─────────────────────────────────────────────────────────────────────────────

// Normalize bill number for comparison — remove leading zeros, lowercase, trim

// ─────────────────────────────────────────────────────────────────────────────
// Calls our own Vercel /api/scan proxy — no CORS issue, API key stays on server
async function extractWithClaude(
  maskedText: string,
  vendorNames: string[],
): Promise<{
  customerName: string; amount: string; date: string;
  billNumber: string; vendorHint: string;
  confidence: { customerName: Confidence; amount: Confidence; date: Confidence };
}> {
  const response = await fetch('/api/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maskedText, vendorNames }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    if (response.status === 500 && String(err?.error).includes('not configured')) {
      throw new Error('Bill scanning is not set up on the server yet (ANTHROPIC_API_KEY missing in Vercel).');
    }
    throw new Error(err?.error || `Server error ${response.status}`);
  }
  return response.json();
}


// ─────────────────────────────────────────────────────────────────────────────
// For IMAGE bills: use Tesseract.js OCR locally → mask → send text to Claude
// Tesseract runs 100% in the browser, no server, no image sent anywhere
// ─────────────────────────────────────────────────────────────────────────────
// Everything the OCR engine needs is served from our own origin. Previously
// tesseract.min.js came from cdnjs with no integrity hash and ran on the main
// thread, so a bad response from that CDN could have read the stored bills and
// the Drive token. The engine also pulled its WASM core and language model from
// jsDelivr at runtime, which meant a photographed bill's contents depended on
// two third parties staying honest — awkward for a feature whose whole promise
// is that the image never leaves the device.
//
// The model is the same one it was already downloading (4.0.0_best_int), so
// recognition quality is unchanged. Bundling also makes OCR work offline.
async function extractTextFromImage(file: File): Promise<string> {
  const Tesseract = await import('tesseract.js');

  const result = await Tesseract.recognize(file, 'eng', {
    logger: () => {},          // suppress console spam
    workerPath: tesseractWorkerUrl,
    corePath: '/tesseract',    // directory: picks the SIMD build when available
    langPath: '/tessdata',     // eng.traineddata.gz, served by us
  } as any);

  return result.data.text;
}

async function extractFromImage(
  file: File,
  vendorNames: string[],
): Promise<{ result: any; maskedFields: string[] }> {
  // Step 1: OCR on device — image never leaves
  const rawText = await extractTextFromImage(file);

  // Step 2: Mask sensitive fields locally
  const { maskedText, maskedFields } = maskSensitiveData(rawText);

  // Step 3: Send only masked TEXT to /api/scan proxy (not the image, not to Anthropic directly)
  const result = await extractWithClaude(maskedText, vendorNames);

  return { result, maskedFields };
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared-file pickup (Web Share Target)
// Must stay in sync with public/sw.js, which writes the entry.
// ─────────────────────────────────────────────────────────────────────────────
const SHARE_CACHE = 'billerpro-share';
const SHARE_KEY = '/pending-share';
const SHARE_MAX_AGE_MS = 5 * 60 * 1000;

async function consumePendingShare(): Promise<File | null> {
  if (!('caches' in window)) return null;
  try {
    const cache = await caches.open(SHARE_CACHE);
    const res = await cache.match(SHARE_KEY);
    if (!res) return null;

    // Delete first, so a file that somehow fails to process can't re-trigger
    // this on every single app open.
    await cache.delete(SHARE_KEY);

    // Ignore anything stale — otherwise a share that was never opened would
    // ambush the user days later, mid-way through unrelated work.
    const sharedAt = Number(res.headers.get('X-Shared-At') || 0);
    if (!sharedAt || Date.now() - sharedAt > SHARE_MAX_AGE_MS) return null;

    const blob = await res.blob();
    if (!blob.size) return null;

    let name = 'shared-bill.pdf';
    try { name = decodeURIComponent(res.headers.get('X-File-Name') || '') || name; } catch { /* keep default */ }
    const type = res.headers.get('Content-Type') || blob.type || 'application/pdf';

    return new File([blob], name, { type });
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN COMPONENT
// ─────────────────────────────────────────────────────────────────────────────
export function UploadBill() {
  const { state, addBill, getVendor, setActiveTab, setSelectedMonth } = useApp();

  const [stage, setStage] = useState<Stage>('upload');
  const [fileName, setFileName] = useState('');
  const [maskedFields, setMaskedFields] = useState<string[]>([]);
  const [stageLabel, setStageLabel] = useState('');
  const [duplicateBill, setDuplicateBill] = useState<{ billNo: string; existingBill: any } | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // ── WhatsApp / Share Target handler ────────────────────────────────────
  // Sharing a bill from WhatsApp makes the service worker stash the file in a
  // cache and redirect here; this picks it up on mount.
  //
  // Deliberately NOT gated on `?tab=upload` being in the URL: Layout's own
  // effect calls history.replaceState('/') as soon as it sees that parameter,
  // and it runs before this component is mounted, so the parameter is always
  // gone by the time we get here. Reading the cache unconditionally is cheap
  // and does not depend on that ordering.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const file = await consumePendingShare();
      if (file && !cancelled) handleFile(file);
    })();

    return () => { cancelled = true; };
  }, []); // eslint-disable-line


  // Extracted fields
  const [extractedDate, setExtractedDate] = useState('');
  const [extractedVendorId, setExtractedVendorId] = useState('');
  const [extractedCustomer, setExtractedCustomer] = useState('');
  const [extractedAmount, setExtractedAmount] = useState('');
  const [extractedBillNo, setExtractedBillNo] = useState('');
  const [vendorHint, setVendorHint] = useState('');
  const [confidence, setConfidence] = useState<{ customerName: Confidence; amount: Confidence; date: Confidence }>({
    customerName: 'high', amount: 'high', date: 'high',
  });

  const selectedVendor = getVendor(extractedVendorId);
  // Strict parse: parseFloat('48,000') is 48.
  const amount = parseAmount(extractedAmount) ?? 0;
  const cut = selectedVendor ? billCut({ vendorId: selectedVendor.id, amount } as any, state.vendors) : 0;
  const [softDup, setSoftDup] = useState<DuplicateMatch | null>(null);

  // One place that turns the AI's answer into form fields, used by both the
  // normal scan and "Scan anyway". Anything it cannot read is left blank and
  // flagged, so the person fills it in rather than the app guessing.
  function applyResult(result: any, fallbackBillNo?: string | null) {
    const conf = { customerName: 'high', amount: 'high', date: 'high', ...(result?.confidence || {}) } as
      { customerName: Confidence; amount: Confidence; date: Confidence };
    const amt = parseAmount(result?.amount);
    if (amt === null) conf.amount = 'low';
    let date = toISODate(result?.date);
    if (!date) conf.date = 'low';                 // blank: must be picked, never silently "today"
    else if (date > todayISO()) conf.date = 'low'; // a future date is almost always a misread year
    setExtractedDate(date);
    setExtractedCustomer(typeof result?.customerName === 'string' ? result.customerName : '');
    setExtractedAmount(amt === null ? '' : String(amt));
    setExtractedBillNo((typeof result?.billNumber === 'string' && result.billNumber) || fallbackBillNo || '');
    setVendorHint(typeof result?.vendorHint === 'string' ? result.vendorHint : '');
    setConfidence(conf);
    setExtractedVendorId(matchVendor(result?.vendorHint || '', state.vendors));
    setSoftDup(null);
    setStage('review');
  }


  // ── Main file handler ──────────────────────────────────────────────────────
  async function handleFile(file: File) {
    if (!file) return;

    const allowed = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.type)) {
      toast.error('Please upload a PDF, JPG, or PNG');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast.error('File too large. Max 20MB.');
      return;
    }

    setFileName(file.name);
    setMaskedFields([]);

    try {
      let result: any;
      let pdfBillNo: string | null = null;

      if (file.type === 'application/pdf') {
        // ── PDF FLOW: local extract → mask → Claude text ──────────────────
        setStage('extracting');
        setStageLabel('Reading PDF text locally...');
        const rawText = await extractTextFromPDF(file);

        // ── DUPLICATE CHECK (free — runs before Claude) ───────────────────
        setStageLabel('Checking for duplicate bill...');
        const hit = preCheckDuplicate(rawText, state.bills, state.vendors);
        if (hit) {
          setDuplicateBill({ billNo: hit.billNo, existingBill: hit.bill });
          setPendingFile(file);
          setStage('duplicate');
          return; // stop before the paid AI call
        }

        setStageLabel('Masking sensitive fields...');
        const { maskedText, maskedFields: mf } = maskSensitiveData(rawText);
        setMaskedFields(mf);

        setStage('processing');
        setStageLabel('Sending to Claude AI...');
        result = await extractWithClaude(maskedText, state.vendors.map(v => v.name));
        pdfBillNo = quickExtractBillNumber(rawText);

      } else {
        // ── IMAGE FLOW: send to Claude with strict no-bank-data prompt ────
        // IMAGE FLOW: OCR locally → mask → send text only to Claude
        setStage('extracting');
        setStageLabel('Reading image text on device (OCR)...');
        const { result: imgResult, maskedFields: imgMf } = await extractFromImage(
          file, state.vendors.map(v => v.name)
        );
        result = imgResult;
        setMaskedFields(imgMf.length > 0 ? imgMf : ['No sensitive fields found']);
      }

      // If the AI misses the bill number, keep the one read straight from the
      // PDF text — without it, exact-duplicate detection cannot work.
      applyResult(result, pdfBillNo);

    } catch (err: any) {
      console.error(err);
      toast.error(err.message || 'Failed to read bill. Try again.');
      setStage('upload');
    }
  }

  // ── Save bill ──────────────────────────────────────────────────────────────
  function saveBill() {
    if (!extractedVendorId) { toast.error('Please select a vendor'); return; }
    if (!extractedCustomer.trim()) { toast.error('Customer name is required'); return; }
    if (amount <= 0) { toast.error('Bill amount must be greater than 0'); return; }
    // Must be a real YYYY-MM-DD — a malformed date stores fine but then the
    // bill never matches any month filter and looks lost.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(extractedDate)) {
      toast.error('Please pick a valid bill date');
      return;
    }

    const match = findDuplicate(
      { vendorId: extractedVendorId, billNumber: extractedBillNo.trim(), amount, date: extractedDate }, state.bills);
    if (match?.kind === 'exact') {
      toast.error(`Bill #${extractedBillNo.trim()} is already saved for this vendor (${formatBillDate(match.bill.date)}, ₹${match.bill.amount.toLocaleString('en-IN')})`);
      return;
    }
    if (match && !(softDup && softDup.bill.id === match.bill.id)) {
      setSoftDup(match);   // ask once; a second tap on "Save anyway" goes through
      return;
    }

    addBill({
      vendorId: extractedVendorId,
      customerName: extractedCustomer.trim(),
      amount,
      date: extractedDate,
      confidence: confidence.amount,
      billNumber: extractedBillNo.trim() || undefined,
      notes: vendorHint ? `Issuer: ${vendorHint}` : undefined,
    });

    // Show the month the bill belongs to, not whatever month happened to be on
    // screen. A bill is dated when the vendor issued it, which is usually not
    // today — so landing back on the current month made a bill that had just
    // saved correctly look like it had vanished.
    setSelectedMonth(localMonthStr(extractedDate));

    try { navigator.vibrate?.([12, 40, 18]); } catch { /* no vibration on this device */ }
    toast.success(`Bill saved! Your cut: ${formatCurrency(Math.round(cut))} 🎉`);

    // Reset
    setStage('upload');
    setFileName('');
    setMaskedFields([]);
    setExtractedDate('');
    setExtractedVendorId('');
    setExtractedCustomer('');
    setExtractedAmount('');
    setExtractedBillNo('');
    setVendorHint('');
    setActiveTab('home');
  }

  // ── Confidence icon ────────────────────────────────────────────────────────
  const ConfBadge = ({ level }: { level: Confidence }) => {
    if (level === 'high') return <CheckCircle2 style={{ width: 15, height: 15, color: '#5C9A6F' }} />;
    return <AlertTriangle style={{ width: 15, height: 15, color: '#D4A853' }} />;
  };

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div style={{ padding: '24px 20px 100px' }}>

      {/* Header */}
      <div style={{ marginBottom: 24, display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.02em', color: 'var(--text-primary)', margin: '0 0 4px' }}>Upload Bill</h2>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0, lineHeight: 1.45 }}>
            Add a PDF or a photo. The AI reads the details for you.
          </p>
        </div>
        <div style={{
            display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, whiteSpace: 'nowrap',
            padding: '6px 11px', borderRadius: 999,
            background: 'rgba(92,154,111,0.12)', fontSize: 12, fontWeight: 650, color: '#5C9A6F',
          }}>
          <span style={{ position: 'relative', width: 8, height: 8, display: 'inline-flex' }}>
            <motion.span animate={{ scale: [1, 2.2], opacity: [0.5, 0] }} transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut' }}
              style={{ position: 'absolute', inset: 0, borderRadius: 999, background: '#5C9A6F' }} />
            <span style={{ position: 'relative', width: 8, height: 8, borderRadius: 999, background: '#5C9A6F' }} />
          </span>
          AI ready
        </div>
      </div>

      {/* Hidden file inputs */}
      <input ref={fileInputRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" style={{ display: 'none' }}
        onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />
      <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
        onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />

      <AnimatePresence mode="wait">

        {/* ── UPLOAD ── */}
        {stage === 'upload' && (
          <motion.div key="upload" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>

            <motion.button onClick={() => fileInputRef.current?.click()} whileTap={{ scale: 0.98 }}
              style={{
                width: '100%', padding: '52px 0', borderRadius: 24, cursor: 'pointer',
                border: `2px dashed rgba(217,119,87,0.38)`,
                background: 'radial-gradient(100% 90% at 50% 0%, rgba(217,119,87,0.14) 0%, rgba(217,119,87,0.04) 70%), var(--bg-card)',
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14,
              }}>
              <motion.div
                animate={{ y: [0, -5, 0] }}
                transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
                style={{ width: 64, height: 64, borderRadius: 20, background: 'linear-gradient(135deg, #E8A06A, #C4613C)', boxShadow: '0 10px 24px rgba(196,97,60,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <CloudUpload style={{ width: 28, height: 28, color: '#fff' }} />
              </motion.div>
              <div style={{ textAlign: 'center' }}>
                <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)', margin: '0 0 4px' }}>
                  Tap to upload PDF or photo
                </p>
                <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>PDF, JPG, PNG supported</p>
              </div>
            </motion.button>

            {/* Privacy badge */}
            {(
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '14px 0', padding: '10px 14px', borderRadius: 14, background: 'rgba(92,154,111,0.10)', border: '1px solid rgba(92,154,111,0.2)' }}>
                <ShieldCheck style={{ width: 16, height: 16, color: '#5C9A6F', flexShrink: 0 }} />
                <p style={{ fontSize: 12, color: '#5C9A6F', margin: 0, lineHeight: 1.4 }}>
                  <strong>Privacy protected:</strong> Bank account numbers & IFSC codes are automatically masked before any data is sent to AI
                </p>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '16px 0' }}>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              <span style={{ fontSize: 13, color: '#C4BFB6', fontWeight: 500 }}>OR</span>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
            </div>

            {/* Phones open the camera straight away (capture="environment").
                Computers ignore that and show the file picker, so a Camera
                button there only duplicated Choose File: shown on touch
                screens only. */}
            <div style={{ display: 'grid', gridTemplateColumns: hasTouchCamera ? '1fr 1fr' : '1fr', gap: 12 }}>
              {[
                { label: 'Choose File', sub: 'PDF or image', icon: FolderOpen, color: '#D97757', bg: '#FDF5F0', action: () => fileInputRef.current?.click() },
                ...(hasTouchCamera ? [{ label: 'Camera', sub: 'Photo of bill', icon: Camera, color: '#5C9A6F', bg: '#EEF5F0', action: () => cameraInputRef.current?.click() }] : []),
              ].map(item => (
                <motion.button key={item.label} onClick={item.action} whileTap={{ scale: 0.96 }}
                  style={{
                    padding: '18px 0', borderRadius: 18, background: 'var(--bg-card)',
                    boxShadow: '0 1px 2px rgba(26,24,22,0.04), 0 6px 18px rgba(26,24,22,0.05)', border: '1px solid var(--border)', cursor: 'pointer',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 9,
                  }}>
                  <div style={{ width: 42, height: 42, borderRadius: 11, background: item.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <item.icon style={{ width: 19, height: 19, color: item.color }} />
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', margin: '0 0 2px' }}>{item.label}</p>
                    <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>{item.sub}</p>
                  </div>
                </motion.button>
              ))}
            </div>
          </motion.div>
        )}

        {/* ── EXTRACTING / PROCESSING ── */}
        {(stage === 'extracting' || stage === 'processing') && (
          <motion.div key="processing" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 64, paddingBottom: 64 }}>

            <motion.div animate={{ rotate: 360 }} transition={{ duration: 1.5, repeat: Infinity, ease: 'linear' }} style={{ marginBottom: 20 }}>
              <Loader2 style={{ width: 48, height: 48, color: '#D97757' }} />
            </motion.div>

            <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--text-primary)', margin: '0 0 8px', textAlign: 'center' }}>
              {stage === 'extracting' ? 'Reading bill locally...' : 'AI extracting details...'}
            </p>
            <p style={{ fontSize: 14, color: 'var(--text-muted)', margin: '0 0 4px', textAlign: 'center' }}>{stageLabel}</p>
            {fileName && <p style={{ fontSize: 12, color: '#C4BFB6', margin: 0 }}>{fileName}</p>}

            {/* Step progress */}
            <div style={{ marginTop: 28, display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: 280 }}>
              {[
                { label: 'Read text on device (no upload)', done: stage === 'processing' || stage === 'review' },
                { label: 'Mask bank account & IFSC code', done: stage === 'processing' || stage === 'review' },
                { label: 'Send clean text to Claude AI', done: stage === 'review' },
              ].map((step, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{
                    width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                    background: step.done ? '#5C9A6F' : (i === (stage === 'extracting' ? 0 : 1) ? '#D97757' : 'var(--border)'),
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    {step.done
                      ? <CheckCircle2 style={{ width: 13, height: 13, color: '#fff' }} />
                      : <span style={{ fontSize: 11, color: '#fff', fontWeight: 700 }}>{i + 1}</span>}
                  </div>
                  <span style={{ fontSize: 13, color: step.done ? '#5C9A6F' : 'var(--text-muted)', fontWeight: step.done ? 500 : 400 }}>
                    {step.label}
                  </span>
                </div>
              ))}
            </div>
          </motion.div>
        )}

        {/* ── DUPLICATE WARNING ── */}
        {stage === 'duplicate' && duplicateBill && (
          <motion.div key="duplicate" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 32 }}>

            {/* Warning icon */}
            <div style={{ width: 72, height: 72, borderRadius: 20, background: '#FBF5E8', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 20 }}>
              <span style={{ fontSize: 36 }}>⚠️</span>
            </div>

            <h3 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 8px', textAlign: 'center' }}>
              Same Bill Already Exists!
            </h3>
            <p style={{ fontSize: 14, color: 'var(--text-muted)', margin: '0 0 24px', textAlign: 'center', lineHeight: 1.6 }}>
              Bill <strong style={{ color: '#D97757' }}>#{duplicateBill.billNo}</strong> was already scanned and saved.
              Uploading it again would waste an API credit.
            </p>

            {/* Existing bill info */}
            <div style={{ width: '100%', padding: '16px', borderRadius: 14, background: '#FDF5F0', border: '1px solid rgba(217,119,87,0.2)', marginBottom: 24 }}>
              <p style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', margin: '0 0 8px', letterSpacing: '0.05em' }}>EXISTING SAVED BILL</p>
              <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)', margin: '0 0 4px' }}>{duplicateBill.existingBill.customerName}</p>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 4px' }}>
                ₹{duplicateBill.existingBill.amount.toLocaleString('en-IN')} · {formatBillDate(duplicateBill.existingBill.date)} · {vendorNameFor(duplicateBill.existingBill, state.vendors)}
              </p>
              <p style={{ fontSize: 12, color: '#ADA79F', margin: 0 }}>{duplicateBill.existingBill.notes}</p>
            </div>

            {/* Action buttons */}
            <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                onClick={() => { setStage('upload'); setFileName(''); setDuplicateBill(null); setPendingFile(null); }}
                style={{ width: '100%', padding: '15px 0', borderRadius: 15, color: '#fff', border: 'none', cursor: 'pointer', background: 'linear-gradient(135deg, #5C9A6F, #4A8A5D)', fontSize: 16, fontWeight: 600 }}>
                Go Back (Recommended)
              </button>
              <button
                onClick={async () => {
                  // User insists — proceed anyway, skipping duplicate check
                  if (!pendingFile) return;
                  const file = pendingFile;
                  setDuplicateBill(null);
                  setPendingFile(null);
                  setStage('processing');
                  setStageLabel('Sending to Claude AI...');
                  try {
                    const rawText = await extractTextFromPDF(file);
                    const { maskedText, maskedFields: mf } = maskSensitiveData(rawText);
                    setMaskedFields(mf);
                    applyResult(await extractWithClaude(maskedText, state.vendors.map(v => v.name)), quickExtractBillNumber(rawText));
                  } catch (err: any) {
                    toast.error(err.message || 'Failed. Try again.');
                    setStage('upload');
                  }
                }}
                style={{ width: '100%', padding: '13px 0', borderRadius: 15, color: '#C45C4A', background: 'transparent', border: '1px solid var(--border)', fontSize: 14, fontWeight: 500, cursor: 'pointer' }}>
                Scan Anyway (Uses API Credit)
              </button>
            </div>
          </motion.div>
        )}

        {/* ── REVIEW ── */}
        {stage === 'review' && (
          <motion.div key="review" initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }}>

            {/* Privacy confirmation */}
            {maskedFields.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 14px', borderRadius: 12, background: '#EEF5F0', border: '1px solid rgba(92,154,111,0.2)', marginBottom: 14 }}>
                <ShieldCheck style={{ width: 15, height: 15, color: '#5C9A6F', flexShrink: 0, marginTop: 1 }} />
                <p style={{ fontSize: 12, color: '#5C9A6F', margin: 0, lineHeight: 1.5 }}>
                  <strong>Masked before sending:</strong> {maskedFields.join(', ')}
                </p>
              </div>
            )}

            {/* File badge */}
            <div style={{ padding: '12px 14px', borderRadius: 14, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.05)', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 38, height: 46, borderRadius: 8, background: 'var(--bg-secondary)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--text-muted)' }}>PDF</span>
              </div>
              <div style={{ flex: 1 }}>
                <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', margin: '0 0 2px' }}>{fileName}</p>
                {vendorHint && <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>Issuer: {vendorHint}{extractedBillNo ? ` · Bill #${extractedBillNo}` : ''}</p>}
              </div>
              <CheckCircle2 style={{ width: 18, height: 18, color: '#5C9A6F' }} />
            </div>

            <p style={{ fontSize: 12, color: '#ADA79F', margin: '0 0 10px', fontWeight: 500 }}>
              Review and edit if needed, then save
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>

              {/* Date */}
              <div style={{ padding: '13px 15px', borderRadius: 13, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
                  <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)' }}>Invoice Date</label>
                  <ConfBadge level={confidence.date} />
                </div>
                <input type="date" value={extractedDate} onChange={e => setExtractedDate(e.target.value)}
                  style={{ width: '100%', fontSize: 16, fontWeight: 500, color: 'var(--text-primary)', background: 'transparent', border: 'none', outline: 'none' }} />
              </div>

              {/* Bill number */}
              {extractedBillNo && (
                <div style={{ padding: '13px 15px', borderRadius: 13, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.05)' }}>
                  <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)', display: 'block', marginBottom: 5 }}>Bill / Invoice No.</label>
                  <input value={extractedBillNo} onChange={e => setExtractedBillNo(e.target.value)}
                    style={{ width: '100%', fontSize: 16, fontWeight: 500, color: 'var(--text-primary)', background: 'transparent', border: 'none', outline: 'none' }} />
                </div>
              )}

              {/* Vendor */}
              <div style={{ padding: '13px 15px', borderRadius: 13, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
                  <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)' }}>Vendor (who pays your cut)</label>
                  {selectedVendor ? <CheckCircle2 style={{ width: 15, height: 15, color: '#5C9A6F' }} /> : <AlertTriangle style={{ width: 15, height: 15, color: '#D4A853' }} />}
                </div>
                {state.vendors.length > 0 ? (
                  <select value={extractedVendorId} onChange={e => setExtractedVendorId(e.target.value)}
                    style={{ width: '100%', fontSize: 16, fontWeight: 500, color: 'var(--text-primary)', background: 'transparent', border: 'none', outline: 'none' }}>
                    <option value="">Select vendor</option>
                    {state.vendors.map(v => <option key={v.id} value={v.id}>{v.name} ({v.cutPercent}%)</option>)}
                  </select>
                ) : (
                  <p style={{ fontSize: 14, color: '#C45C4A', margin: 0 }}>No vendors yet. Add one in Settings first</p>
                )}
              </div>

              {/* Customer */}
              <div style={{ padding: '13px 15px', borderRadius: 13, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
                  <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)' }}>Customer (billed to)</label>
                  <ConfBadge level={confidence.customerName} />
                </div>
                <input value={extractedCustomer} onChange={e => setExtractedCustomer(e.target.value)} placeholder="Customer name"
                  style={{ width: '100%', fontSize: 16, fontWeight: 500, color: 'var(--text-primary)', background: 'transparent', border: 'none', outline: 'none' }} />
              </div>

              {/* Amount */}
              <div style={{ padding: '13px 15px', borderRadius: 13, background: 'var(--bg-card)', boxShadow: '0 1px 3px rgba(26,24,22,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
                  <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)' }}>Net Amount (final total)</label>
                  <ConfBadge level={confidence.amount} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 20, color: 'var(--text-muted)' }}>₹</span>
                  <input type="text" inputMode="decimal" value={extractedAmount} onChange={e => setExtractedAmount(e.target.value)}
                    style={{ flex: 1, fontSize: 26, fontWeight: 700, color: 'var(--text-primary)', background: 'transparent', border: 'none', outline: 'none' }} />
                </div>
              </div>
            </div>

            {/* Cut preview */}
            {selectedVendor && amount > 0 && (
              <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }}
                style={{ marginTop: 12, padding: '14px 16px', borderRadius: 13, background: '#EEF5F0', border: '1px solid rgba(92,154,111,0.2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontSize: 13, color: '#5C9A6F', margin: '0 0 2px', fontWeight: 500 }}>
                      Your {selectedVendor.cutPercent}% cut from {selectedVendor.name}
                    </p>
                    <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0 }}>
                      ₹{amount.toLocaleString('en-IN')} × {selectedVendor.cutPercent}%
                    </p>
                  </div>
                  <p style={{ fontSize: 24, fontWeight: 700, color: '#5C9A6F', margin: 0 }}>
                    {formatCurrency(Math.round(cut))}
                  </p>
                </div>
              </motion.div>
            )}

            {/* Possible duplicate — say exactly which bill, then allow a deliberate second tap */}
            {softDup && (
              <div style={{ marginTop: 14, padding: '12px 14px', borderRadius: 13, background: '#FBF5E8', border: '1px solid rgba(212,168,83,0.4)', display: 'flex', gap: 9 }}>
                <AlertTriangle style={{ width: 16, height: 16, color: '#B57D52', flexShrink: 0, marginTop: 2 }} />
                <p style={{ fontSize: 13, color: '#8B6A3E', margin: 0, lineHeight: 1.45 }}>
                  {softDup.kind === 'other_vendor'
                    ? <>Bill #{softDup.bill.billNumber} for {formatCurrency(softDup.bill.amount)} is already saved under <strong>{vendorNameFor(softDup.bill, state.vendors)}</strong>. It may be the same bill filed under the wrong vendor.</>
                    : <>A bill for {formatCurrency(softDup.bill.amount)} from this vendor on {formatBillDate(softDup.bill.date)} ({softDup.bill.customerName || 'no name'}) is already saved. Is this the same bill?</>}
                </p>
              </div>
            )}

            {/* Save / retry */}
            <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <motion.button whileTap={{ scale: 0.97 }} onClick={saveBill}
                style={{
                  width: '100%', padding: '15px 0', borderRadius: 15, color: 'var(--bg-card)', border: 'none', cursor: 'pointer',
                  background: 'linear-gradient(135deg, #5C9A6F, #4A8A5D)',
                  fontSize: 16, fontWeight: 600, boxShadow: '0 4px 14px rgba(92,154,111,0.3)',
                }}>
                {softDup ? 'Save anyway' : 'Save Bill ✓'}
              </motion.button>
              <button onClick={() => { setStage('upload'); setFileName(''); setMaskedFields([]); }}
                style={{ width: '100%', padding: '13px 0', borderRadius: 15, color: 'var(--text-secondary)', background: 'transparent', border: '1px solid var(--border)', fontSize: 14, fontWeight: 500, cursor: 'pointer' }}>
                Upload Different Bill
              </button>
            </div>
          </motion.div>
        )}

      </AnimatePresence>

    </div>
  );
}
