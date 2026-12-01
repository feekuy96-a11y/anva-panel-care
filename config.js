/**
 * ANVA Panel Care — GitHub Pages Frontend Config
 * เชื่อมต่อไปยัง Google Apps Script Web App API (ลงท้ายด้วย /exec)
 * คำเตือน: ห้ามใส่ค่าความลับใดๆ ไว้ในไฟล์นี้เด็ดขาด
 */
window.ANVA_CONFIG = Object.assign({
  API_URL: 'https://script.google.com/macros/s/AKfycbxa3DCEGMzX9-Pgx1iiv9xEFz4waevUs54z4GuOWyRa1K72gq2jpwMCIQ3igLFjihKxyw/exec',
  ACTOR_LABEL: 'owner'
}, window.ANVA_CONFIG || {});
