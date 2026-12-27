(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  /** Index of the riwaya chosen in the form (ayah counts differ per riwaya) */
  let index = null;

  // ── Index helpers ────────────────────────────────────────────────────────

  /** All pages that contain a given sura */
  function getPagesForSura(suraNo) {
    return Object.keys(index.page_to_suras)
      .map(Number)
      .filter((page) => index.page_to_suras[page].includes(suraNo));
  }

  /** Ayah numbers of a sura that start on a given page */
  function getAyahsForSuraOnPage(suraNo, pageNo) {
    const [firstSura, firstAyah] = index.page_start[pageNo - 1];
    const nextPage = index.page_start[pageNo];
    const from = firstSura === suraNo ? firstAyah : 1;
    const to =
      nextPage?.[0] === suraNo && nextPage[1] > 1
        ? nextPage[1] - 1
        : getAyahCount(suraNo, index);
    return range(from, to);
  }

  function range(from, to) {
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }

  // ── Location dropdowns ───────────────────────────────────────────────────

  function fillSelect(id, placeholder, options, value) {
    const select = $(id);
    const empty = new Option(placeholder, '', true);
    empty.disabled = true;
    select.replaceChildren(
      empty,
      ...options.map(([val, label]) => new Option(label, val)),
    );
    select.value = value ?? '';
    if (value) clearFieldError(id);
  }

  /** Rebuild the sura, page and ayah lists so that they always agree. */
  function fillLocation({ sura = null, page = null, aya = null } = {}) {
    if (!index) return;
    fillSelect(
      'r-sura-ar',
      'اختر السورة...',
      Object.entries(index.sura_info).map(([no, info]) => [
        no,
        `${no}. ${info.name_ar}`,
      ]),
      sura,
    );

    const pages = sura ? getPagesForSura(sura) : range(1, TOTAL_PAGES);
    if (sura && !pages.includes(page)) page = pages[0];
    fillSelect(
      'r-page',
      'اختر الصفحة...',
      pages.map((p) => [p, `صفحة ${p}`]),
      page,
    );

    const ayahs = sura && page ? getAyahsForSuraOnPage(sura, page) : [];
    fillSelect(
      'r-aya',
      'اختر الآية...',
      ayahs.map((n) => [n, `آية ${n}`]),
      ayahs.includes(aya) ? aya : ayahs[0],
    );
  }

  const selected = (id) => parseInt($(id).value) || null;

  $('r-sura-ar').addEventListener('change', () =>
    fillLocation({ sura: selected('r-sura-ar') }),
  );

  // Keep the sura if it is on the chosen page, else take the page's first one
  $('r-page').addEventListener('change', () => {
    const page = selected('r-page');
    const suras = index.page_to_suras[page];
    const sura = selected('r-sura-ar');
    fillLocation({ sura: suras.includes(sura) ? sura : suras[0], page });
  });

  $('r-aya').addEventListener('change', () => clearFieldError('r-aya'));

  /** Load the index of the riwaya chosen in the form, then fill the lists */
  async function useRiwaya(getLocation) {
    const riwaya = $('r-riwaya').value;
    try {
      const loaded = await loadQuranIndex(riwaya);
      if ($('r-riwaya').value !== riwaya) return; // changed again meanwhile
      index = loaded;
      fillLocation(getLocation());
    } catch (err) {
      console.error('Report form: failed to load index', err);
      showToast('تعذّر تحميل قائمة السور. تحقّق من اتصالك بالإنترنت.');
    }
  }

  $('r-riwaya').addEventListener('change', () =>
    useRiwaya(() => ({
      sura: selected('r-sura-ar'),
      page: selected('r-page'),
      aya: selected('r-aya'),
    })),
  );

  // ── Pre-fill with the current position ───────────────────────────────────

  window.prefillReportModal = function () {
    const ayah = state.currentAyah;
    $('r-riwaya').value = state.currentRiwaya;
    clearFieldError('r-riwaya');
    return useRiwaya(() =>
      ayah ? { sura: ayah.sura_no, page: ayah.page, aya: ayah.aya_no } : {},
    );
  };

  // ── Inline Validation ────────────────────────────────────────────────────

  const FIELD_ERRORS = {
    'r-email': 'err-email',
    'r-type': 'err-type',
    'r-subject': 'err-subject',
    'r-riwaya': 'err-riwaya',
    'r-sura-ar': 'err-sura-ar',
    'r-page': 'err-page',
    'r-aya': 'err-aya',
    'r-details': 'err-details',
  };

  const FIELD_MESSAGES = {
    'r-email': {
      empty: 'البريد الإلكتروني مطلوب.',
      invalid: 'أدخل بريداً إلكترونياً صحيحاً.',
    },
    'r-type': { empty: 'يرجى اختيار نوع الرسالة.' },
    'r-subject': { empty: 'عنوان الموضوع مطلوب.' },
    'r-riwaya': { empty: 'يرجى اختيار الرواية.' },
    'r-sura-ar': { empty: 'يرجى اختيار السورة.' },
    'r-page': { empty: 'يرجى اختيار الصفحة.' },
    'r-aya': { empty: 'يرجى اختيار الآية.' },
    'r-details': { empty: 'تفاصيل الرسالة مطلوبة.' },
  };

  function showFieldError(fieldId, msg) {
    const errEl = document.getElementById(FIELD_ERRORS[fieldId]);
    const input = document.getElementById(fieldId);
    if (errEl) errEl.textContent = msg;
    if (input) input.classList.add('report-input--error');
  }

  function clearFieldError(fieldId) {
    const errEl = document.getElementById(FIELD_ERRORS[fieldId]);
    const input = document.getElementById(fieldId);
    if (errEl) errEl.textContent = '';
    if (input) input.classList.remove('report-input--error');
  }

  function validateField(fieldId) {
    const el = document.getElementById(fieldId);
    const msg = FIELD_MESSAGES[fieldId];
    if (!el || !msg) return true;
    const val = el.value.trim();
    if (!val) {
      showFieldError(fieldId, msg.empty);
      return false;
    }
    if (fieldId === 'r-email') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
        showFieldError(fieldId, msg.invalid);
        return false;
      }
    }
    clearFieldError(fieldId);
    return true;
  }

  // Live validation on text/email/textarea
  ['r-email', 'r-subject', 'r-details'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('blur', () => validateField(id));
      el.addEventListener('input', () => {
        if (el.classList.contains('report-input--error')) validateField(id);
      });
    }
  });
  ['r-type', 'r-riwaya'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => validateField(id));
  });

  function resetForm() {
    $('reportForm').reset();
    fillLocation();
    Object.keys(FIELD_ERRORS).forEach((id) => clearFieldError(id));
  }

  // Reset on modal close
  $('reportModal').addEventListener('hidden.bs.modal', () => {
    resetForm();
    const status = $('r-status');
    status.style.display = 'none';
    status.className = 'report-status';
  });

  // ── Form submission ──────────────────────────────────────────────────────

  const REPORT_SCRIPT_URL =
    'https://script.google.com/macros/s/AKfycbz0a0HARrBElD6zDXmfGLNTxwxLQT4YCw_HQ-mDKocRfwrogIy3cdBH9UQ2eFwlNbdcEA/exec';

  const getBase64 = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        let encoded = reader.result.toString().replace(/^data:(.*,)?/, '');
        if (encoded.length % 4 > 0)
          encoded += '='.repeat(4 - (encoded.length % 4));
        resolve(encoded);
      };
      reader.onerror = (err) => reject(err);
    });

  document
    .getElementById('reportForm')
    .addEventListener('submit', async (e) => {
      e.preventDefault();

      const allValid = Object.keys(FIELD_ERRORS)
        .map((id) => validateField(id))
        .every(Boolean);
      if (!allValid) return;

      const btn = document.getElementById('r-submit-btn');
      const status = document.getElementById('r-status');

      btn.disabled = true;
      btn.innerHTML =
        '<span class="spinner-border spinner-border-sm me-2"></span>جارٍ المعالجة...';
      status.style.display = 'none';
      status.className = 'report-status';

      try {
        // Resolve sura_name_ar from index (no quranData scan needed)
        const suraNo = parseInt(document.getElementById('r-sura-ar').value);
        const suraAr =
          index?.sura_info?.[suraNo]?.name_ar?.trim() || String(suraNo);

        const payload = {
          email: document.getElementById('r-email').value.trim(),
          message_type: document.getElementById('r-type').value,
          subject_title: document.getElementById('r-subject').value.trim(),
          message_details: document.getElementById('r-details').value.trim(),
          riwaya: document.getElementById('r-riwaya').value,
          sura_name_ar: suraAr,
          aya_no: document.getElementById('r-aya').value,
          page: document.getElementById('r-page').value,
        };

        const fileInput = document.getElementById('r-upload');
        const filesArray = [];

        if (fileInput.files.length > 0) {
          btn.innerHTML =
            '<span class="spinner-border spinner-border-sm me-2"></span>جارٍ معالجة الملفات...';
          for (let i = 0; i < fileInput.files.length; i++) {
            const file = fileInput.files[i];
            if (
              !file.type.startsWith('image/') &&
              file.type !== 'application/pdf'
            ) {
              throw new Error(
                `"${file.name}" غير مقبول. الملفات المسموح بها: صور وPDF فقط.`,
              );
            }
            filesArray.push({
              fileName: file.name,
              mimeType: file.type,
              fileData: await getBase64(file),
            });
          }
        }

        payload.files = filesArray;
        btn.innerHTML =
          '<span class="spinner-border spinner-border-sm me-2"></span>جارٍ الإرسال...';

        const response = await fetch(REPORT_SCRIPT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(payload),
        }).catch(() => {
          throw new Error('تعذّر الاتصال بالخادم. تحقّق من اتصالك بالإنترنت.');
        });

        const result = await response.json().catch(() => {
          throw new Error('أعاد الخادم رداً غير متوقع. يرجى المحاولة لاحقاً.');
        });

        if (result.status === 'success') {
          const count = filesArray.length;
          status.className = 'report-status report-status--success';
          status.textContent =
            count > 0
              ? `تم إرسال التقرير بنجاح مع ${count} مرفق! شكراً لك.`
              : 'تم إرسال التقرير بنجاح! شكراً لك على مساهمتك.';
          status.style.display = 'block';
          resetForm(); // a second click must not send the same report again
        } else {
          throw new Error(result.message || 'أعاد الخادم خطأً غير متوقع.');
        }
      } catch (error) {
        console.error(error);
        status.className = 'report-status report-status--error';
        status.textContent =
          error.message || 'فشل إرسال التقرير. يرجى المحاولة مرة أخرى.';
        status.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-send-fill me-2"></i>إرسال التقرير';
      }
    });
})();
