// What moderators and the owner hear about reports: a number on the menu button and in the menu, a short message
// when a new one arrives while the page is open, and notifications on this device if they want them.

const keyBytes = (key) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canNotify = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const words = (n) => (n === 1 ? '1 Report' : `${n} Reports`);

function el(tag, className, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

async function tell(method, body) {
  const res = await fetch('/api/notify', {
    method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'That did not work. Please try again.');
}

// getStaff() is the `staff` of /api/me: { name, home, reports, reportsAt, pushKey, notify }
export function createStaffNews({ btn, getStaff, onToast = () => {} }) {
  const count = () => getStaff()?.reports || 0;
  let badged = false;

  async function turnOn(staff) {
    if (await Notification.requestPermission() !== 'granted') throw new Error('This browser blocks notifications from here. You can allow them in its settings.');
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const key = keyBytes(staff.pushKey);
    let sub = await reg.pushManager.getSubscription();
    const old = sub && new Uint8Array(sub.options.applicationServerKey || []);
    if (old && (old.length !== key.length || old.some((b, i) => b !== key[i]))) { await sub.unsubscribe(); sub = null; }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys } = sub.toJSON();
    await tell('POST', { endpoint, keys });
  }

  async function turnOff() {
    await tell('DELETE');
    const reg = await navigator.serviceWorker.getRegistration('/');
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
  }

  function notifyRow(staff) {
    if (!canNotify()) {
      return isApple() ? el('p', 'account-empty', 'To get notifications about reports on an iPhone or iPad, add this site to your Home Screen and open it from there.') : null;
    }
    const label = el('label', 'account-check');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = Boolean(staff.notify);
    label.append(box, el('span', '', 'Notify me about reports'));
    box.addEventListener('change', async () => {
      box.disabled = true;
      try {
        if (box.checked) await turnOn(staff); else await turnOff();
        staff.notify = box.checked;
        onToast(box.checked ? 'This device will tell you about new reports.' : 'No more notifications on this device.', 2800);
      } catch (err) {
        box.checked = !box.checked;
        onToast(/^[A-Z].*\.$/.test(err.message) ? err.message : 'This browser could not turn on notifications.', 4200);
      }
      box.disabled = false;
    });
    return label;
  }

  function sync() {
    const n = count();
    btn.querySelector('.report-count')?.remove();
    if (n > 0) {
      btn.append(el('span', 'report-count', n > 99 ? '99+' : String(n)));
      btn.setAttribute('aria-label', `${btn.getAttribute('aria-label')}. ${words(n)} waiting`);
    }
    // The number on the icon of the installed app; gone as well when somebody signs out
    if ((getStaff() || badged) && 'setAppBadge' in navigator) (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
    badged = n > 0;
  }

  return {
    sync,
    // For the menu, below the name
    rows(staff) {
      const out = [];
      if (staff.reports > 0) {
        const a = el('a', 'account-link account-reports', `${words(staff.reports)} Waiting`);
        a.href = staff.reportsAt;
        out.push(a);
      }
      const row = notifyRow(staff);
      if (row) out.push(row);
      return out;
    },
    // The live message of the server: { reports, canvasId, isNew }
    onNews({ reports, canvasId, isNew }) {
      const staff = getStaff();
      if (!staff) return false;
      staff.reports = reports;
      staff.reportsAt = canvasId == null ? staff.home : `${staff.home}/canvas/${canvasId}#reports`;
      sync();
      if (isNew) onToast(`New report. ${words(reports)} waiting in your menu.`, 4200);
      return true;
    },
  };
}
