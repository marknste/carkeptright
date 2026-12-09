// Builds the resale PDF in the browser (no server needed). Libraries load only when first used.
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js',
];
function load(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the PDF tool. Check your connection.'));
    document.head.appendChild(s);
  });
}
const money = (n) => (n == null || n === '' ? '' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const mi = (n) => (n == null ? '' : Number(n).toLocaleString());
const d = (x) => (x ? new Date(String(x).slice(0, 10) + 'T12:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

export async function makePdf({ vehicle: v, services, purchases, schedule }, branded) {
  for (const s of LIBS) await load(s);
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth();
  const name = `${v.year ?? ''} ${v.make} ${v.model}${v.trim ? ' ' + v.trim : ''}`.trim();

  doc.setFillColor(11, 61, 145); doc.rect(0, 0, W, 80, 'F');
  doc.setTextColor(255); doc.setFontSize(20); doc.text('Vehicle Service History', 40, 38);
  doc.setFontSize(12); doc.text(name, 40, 60);
  doc.setTextColor(20);

  const total = [...services, ...purchases].reduce((a, r) => a + Number(r.cost || 0), 0);
  const facts = [
    ['Vehicle', name], ['VIN', v.vin || 'Not provided'], ['Engine type', v.fuel_type || ''],
    ['Current mileage', v.current_mileage != null ? `${mi(v.current_mileage)} mi` : ''],
    ['Owned since', v.purchase_date ? `${d(v.purchase_date)}${v.purchase_mileage != null ? ` at ${mi(v.purchase_mileage)} mi` : ''}` : ''],
    ['Records', `${services.length} service${services.length === 1 ? '' : 's'}, ${purchases.length} purchase${purchases.length === 1 ? '' : 's'}, ${money(total)} total`],
  ];
  doc.autoTable({ startY: 100, body: facts, theme: 'plain', styles: { fontSize: 11, cellPadding: 3 }, columnStyles: { 0: { fontStyle: 'bold', cellWidth: 120 } } });

  const head = { fillColor: [11, 61, 145], textColor: 255 };
  doc.setFontSize(14); doc.text('Service history', 40, doc.lastAutoTable.finalY + 30);
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 38, headStyles: head, styles: { fontSize: 10 },
    head: [['Date', 'Mileage', 'Work done', 'Shop', 'Cost', 'Receipt']],
    body: services.length ? services.map((s) => [d(s.date), mi(s.mileage), s.title + (s.notes ? `\n${s.notes}` : ''), s.shop || '', money(s.cost), (s.receipt_paths || s.receipts || []).length ? 'Yes' : '']) : [['', '', 'No services recorded', '', '', '']],
    columnStyles: { 2: { cellWidth: 200 } },
  });

  doc.setFontSize(14); doc.text('Parts and purchases', 40, doc.lastAutoTable.finalY + 30);
  doc.autoTable({
    startY: doc.lastAutoTable.finalY + 38, headStyles: head, styles: { fontSize: 10 },
    head: [['Date', 'Item', 'Brand', 'Cost', 'Warranty until', 'Receipt']],
    body: purchases.length ? purchases.map((p) => [d(p.date), p.description, p.brand || '', money(p.cost), p.warranty_expires ? d(p.warranty_expires) + (p.warranty_miles ? ` / ${mi(p.warranty_miles)} mi` : '') : '', (p.receipt_paths || p.receipts || []).length ? 'Yes' : '']) : [['', 'No purchases recorded', '', '', '', '']],
  });

  if (schedule?.length) {
    doc.setFontSize(14); doc.text('Maintenance schedule status', 40, doc.lastAutoTable.finalY + 30);
    doc.autoTable({
      startY: doc.lastAutoTable.finalY + 38, headStyles: head, styles: { fontSize: 10 },
      head: [['Item', 'Interval', 'Last done']],
      body: schedule.map((i) => [i.name, [i.interval_miles ? `${mi(i.interval_miles)} mi` : '', i.interval_months ? `${i.interval_months} months` : ''].filter(Boolean).join(' or '), i.last_done_date ? `${d(i.last_done_date)}${i.last_done_mileage ? ' at ' + mi(i.last_done_mileage) + ' mi' : ''}` : 'Not recorded']),
    });
  }

  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(110);
    const foot = `Generated ${new Date().toLocaleDateString()} from owner-entered records${branded ? ' · Made free with CarKeptRight' : ''} · Page ${i} of ${pages}`;
    doc.text(foot, 40, doc.internal.pageSize.getHeight() - 24);
  }
  doc.save(`${name.replace(/[^\w]+/g, '-')}-service-history.pdf`);
}
