/* Được tiêm vào trang trong trình duyệt tích hợp để agent đọc / click / nhập liệu. */
(function () {
  if (window.__oc) return;
  var SEL = 'a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[contenteditable=""],[contenteditable=true],[onclick],summary,label[for]';
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    var s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  }
  function label(el) {
    var t = el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.title || el.alt || '';
    if (!t && el.querySelector) { var img = el.querySelector('img[alt]'); if (img) t = img.alt; }
    return String(t).trim().replace(/\s+/g, ' ').slice(0, 90);
  }
  function flash(el) {
    try {
      var o = el.style.outline, b = el.style.boxShadow;
      el.style.outline = '3px solid #ff7a93'; el.style.boxShadow = '0 0 0 6px rgba(255,122,147,.25)';
      setTimeout(function () { el.style.outline = o; el.style.boxShadow = b; }, 900);
    } catch (e) {}
  }
  function setValue(el, text) {
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, text); else el.value = text;
  }
  function key(el, type) {
    el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  }
  /* Gõ vào ô contenteditable (Facebook/Lexical/Draft/ProseMirror…): các trình soạn này bỏ qua textContent,
     chỉ nghe beforeinput/input có inputType='insertText'. Dùng execCommand('insertText') + InputEvent thật. */
  function typeEditable(el, text) {
    var host = el.closest('[contenteditable=""],[contenteditable=true]') || el;
    host.focus();
    try {
      var sel = getSelection(), rng = document.createRange();
      rng.selectNodeContents(host); rng.collapse(false);
      sel.removeAllRanges(); sel.addRange(rng);
    } catch (e) {}
    // xoá nội dung cũ nếu có
    try { if (host.textContent) { document.execCommand('selectAll', false, null); document.execCommand('delete', false, null); } } catch (e) {}
    var before = host.textContent;
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) {}
    if (!ok || host.textContent === before) {
      // dự phòng: beforeinput + input InputEvent (nhiều editor nghe cái này)
      try { host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true })); } catch (e) {}
      if (host.textContent === before) {
        // dự phòng cuối: chèn text node rồi báo input
        try {
          var s2 = getSelection(); if (s2.rangeCount) { var r2 = s2.getRangeAt(0); r2.deleteContents(); r2.insertNode(document.createTextNode(text)); r2.collapse(false); }
          else host.textContent = text;
        } catch (e2) { host.textContent = text; }
      }
      try { host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true, cancelable: false })); } catch (e) {}
    }
    host.dispatchEvent(new Event('change', { bubbles: true }));
    return host.textContent.indexOf(text.slice(0, Math.min(12, text.length))) >= 0 || host.textContent.length >= Math.min(text.length, 1);
  }
  window.__oc = {
    els: [],
    read: function (max) {
      max = max || 12000;
      var all = document.querySelectorAll(SEL), els = [];
      for (var k = 0; k < all.length && els.length < 220; k++) if (visible(all[k])) els.push(all[k]);
      this.els = els;
      var items = els.map(function (el, i) {
        var o = { i: i, tag: el.tagName.toLowerCase(), text: label(el) };
        if (el.href) o.href = String(el.href).slice(0, 200);
        if (el.type && el.tagName !== 'BUTTON') o.type = el.type;
        if (el.name) o.name = el.name;
        if (el.value && el.tagName !== 'BUTTON' && el.type !== 'submit') o.value = String(el.value).slice(0, 60);
        if (el.tagName === 'SELECT') o.options = Array.prototype.slice.call(el.options, 0, 15).map(function (op) { return op.text; }).join(' | ');
        if (el.checked) o.checked = true;
        return o;
      });
      var text = (document.body ? document.body.innerText : '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
      return { url: location.href, title: document.title, text: text.slice(0, max), truncated: text.length > max, elements: items,
               scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight } };
    },
    find: function (i, sel) {
      if (sel) return document.querySelector(sel);
      if (i === null || i === undefined) return null;
      var el = this.els[i];
      if (!el || !el.isConnected) { this.read(1); el = this.els[i]; }
      return el || null;
    },
    click: function (i, sel) {
      var el = this.find(i, sel);
      if (!el) return { ok: false, error: 'Không tìm thấy phần tử [' + i + '] — hãy browser.read lại' };
      el.scrollIntoView({ block: 'center' });
      flash(el);
      var lbl = label(el);
      if (el.target === '_blank') el.target = '_self';
      el.click();
      return { ok: true, clicked: lbl };
    },
    type: function (i, sel, text, submit) {
      var el = this.find(i, sel);
      if (!el) return { ok: false, error: 'Không tìm thấy ô nhập [' + i + ']' };
      el.scrollIntoView({ block: 'center' });
      flash(el);
      el.focus();
      if (el.tagName === 'SELECT') {
        var t = String(text).toLowerCase(), hit = -1;
        for (var k = 0; k < el.options.length; k++) {
          var op = el.options[k];
          if (op.value.toLowerCase() === t || op.text.toLowerCase().indexOf(t) >= 0) { hit = k; break; }
        }
        if (hit < 0) return { ok: false, error: 'Không có lựa chọn khớp' };
        el.selectedIndex = hit;
      } else if (el.isContentEditable || el.closest('[contenteditable=""],[contenteditable=true]')) {
        var done = typeEditable(el, text);
        if (!done) return { ok: false, error: 'Ô soạn thảo không nhận chữ (có thể là trình soạn phức tạp) — thử browser_read lại hoặc chụp màn hình' };
        if (submit) { key(el, 'keydown'); key(el, 'keypress'); key(el, 'keyup'); }
        return { ok: true, value: (el.closest('[contenteditable]') || el).textContent.slice(0, 80) };
      } else {
        setValue(el, text);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (submit) {
        key(el, 'keydown'); key(el, 'keypress'); key(el, 'keyup');
        var form = el.form || (el.closest && el.closest('form'));
        if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
      }
      return { ok: true };
    },
    /* tải lên: tìm ô <input type=file> gắn với phần tử (hoặc ô duy nhất trên trang) */
    fileTarget: function (i, sel, want) {
      var el = (i === null && !sel) ? null : this.find(i, sel), inp = null;
      if ((i !== null || sel) && !el) return { ok: false, error: 'Không tìm thấy phần tử [' + i + '] — hãy browser_read lại' };
      // ô <input type=file> có accept khớp với loại tệp muốn tải (ảnh/video…) được ưu tiên
      var accepts = function (f) {
        if (!want || !f.accept) return 0;
        var a = f.accept.toLowerCase();
        if (want === 'image' && a.indexOf('image') >= 0) return 2;
        if (want === 'video' && a.indexOf('video') >= 0) return 2;
        if (a.indexOf(want) >= 0) return 2;
        return 0;
      };
      if (el) {
        if (el.tagName === 'INPUT' && el.type === 'file') inp = el;
        else if (el.control && el.control.type === 'file') inp = el.control;
        else if (el.querySelector && el.querySelector('input[type=file]')) inp = el.querySelector('input[type=file]');
        else {
          var near = el.parentElement;
          for (var up = 0; up < 4 && near && !inp; up++, near = near.parentElement) inp = near.querySelector('input[type=file]');
        }
      } else {
        var all = document.querySelectorAll('input[type=file]'), best = -1;
        for (var k = 0; k < all.length; k++) { var sc = accepts(all[k]) + (all[k].offsetParent ? 0 : 0); if (sc > best) { best = sc; inp = all[k]; } }
        if (!inp) return { ok: false, error: 'Trang không có ô chọn file — chỉ định index/selector của nút "Tải lên"' };
      }
      var t = el || inp, r;
      try { t.scrollIntoView({ block: 'center' }); flash(t); } catch (e) {}
      r = t.getBoundingClientRect();
      window.__ocFileInput = inp;
      return { ok: true, input: !!inp, multiple: !!(inp && inp.multiple), accept: inp ? inp.accept : '',
               x: r.left + r.width / 2, y: r.top + r.height / 2, vw: innerWidth, label: el ? label(el) : 'input[type=file]' };
    },
    setFiles: function (metas) {
      var inp = window.__ocFileInput;
      if (!inp || !inp.isConnected) return { ok: false, error: 'Ô chọn file không còn trên trang' };
      var dt = new DataTransfer(), up = window.__ocUp || {};
      for (var k = 0; k < metas.length; k++) {
        var m = metas[k], bin = atob((up[m.key] || []).join('')), u = new Uint8Array(bin.length);
        for (var j = 0; j < bin.length; j++) u[j] = bin.charCodeAt(j);
        dt.items.add(new File([u], m.name, { type: m.type || 'application/octet-stream', lastModified: Date.now() }));
        delete up[m.key];
      }
      inp.files = dt.files;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, files: Array.prototype.map.call(inp.files, function (f) { return f.name + ' (' + f.size + ' B)'; }) };
    },
    scroll: function (dir, amount) {
      amount = amount || 0.85;
      window.scrollBy(0, (dir === 'up' ? -1 : 1) * innerHeight * amount);
      return { ok: true, y: Math.round(scrollY), height: document.documentElement.scrollHeight };
    }
  };
})();
