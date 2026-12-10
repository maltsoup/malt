const copyButton = document.querySelector('[data-copy]');
const copyLabel = document.querySelector('[data-copy-label]');
const copyStatus = document.querySelector('[data-copy-status]');
const year = document.querySelector('[data-year]');
const modKey = document.querySelector('[data-mod-key]');

if (year) year.textContent = String(new Date().getFullYear());
if (modKey && /mac|iphone|ipad|ipod/i.test(navigator.platform)) modKey.textContent = '⌘';

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Clipboard permission can be denied; try the legacy path below.
    }
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error('Copy failed');
}

if (copyButton) {
  let resetTimer;
  copyButton.addEventListener('click', async () => {
    const url = document.querySelector('link[rel="canonical"]')?.href || location.href;
    try {
      await copyText(url);
      copyLabel.textContent = 'Link copied';
      copyStatus.textContent = 'Link copied to your clipboard.';
    } catch {
      copyLabel.textContent = 'Copy failed';
      copyStatus.textContent = 'Could not copy the link. Bookmark the page instead.';
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copyLabel.textContent = 'Copy link';
      copyStatus.textContent = '';
    }, 2400);
  });
}
