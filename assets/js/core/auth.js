const CURRENT_INSTANCE_ID = 'inst_' + Math.random().toString(36).substring(2, 12) + '_' + Date.now();
let sessionHeartbeatTimer = null;
let activeSessionToken = null;
let csrfToken = null;
let lastApiFailureNoticeAt = 0;

const IS_STANDALONE = window.location.protocol === 'file:';
const nativeFetch = window.fetch.bind(window);

async function refreshCsrfToken() {
  try {
    const res = await nativeFetch('api/auth.php?check=1', { headers: { 'Accept': 'application/json' } });
    const data = await res.json();
    if (data.csrf_token) csrfToken = data.csrf_token;
    askForOwnPasswordIfTemporary(data);
  } catch (e) {
  }
}

function askForOwnPasswordIfTemporary(check) {
  if (check && check.logged_in && check.user && check.user.must_change_password && CURRENT_USER && typeof requirePasswordChange === 'function') {
    requirePasswordChange();
  }
}

async function reportApiWriteFailure(res) {
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    handleSessionTerminated(data.message || 'Your session has expired. Please log in again.');
    return;
  }
  if (typeof loadServerState === 'function') loadServerState();
  if (typeof syncUsersFromDB === 'function') syncUsersFromDB();
  const now = Date.now();
  if (now - lastApiFailureNoticeAt < 5000) return;
  lastApiFailureNoticeAt = now;
  alert(`That change wasn't saved, so the latest saved data has been reloaded.\n\n${data.message || data.error || `HTTP ${res.status}`}`);
}

window.fetch = async function(input, init = {}) {
  const url = typeof input === 'string' ? input : (input?.url || '');
  const method = (init.method || 'GET').toUpperCase();
  const isApiWrite = !IS_STANDALONE && method !== 'GET' && /(^|\/)api\/(schedules|users|rooms)\.php/.test(url);
  if (!isApiWrite) return nativeFetch(input, init);

  if (!csrfToken) await refreshCsrfToken();
  const headers = new Headers(init.headers || {});
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);

  let res;
  try {
    res = await nativeFetch(input, { ...init, headers });
  } catch (e) {
    if (!init.quietFailure) {
      const screenRestored = typeof handleSaveUnreachable === 'function' && handleSaveUnreachable();
      const now = Date.now();
      if (now - lastApiFailureNoticeAt >= 5000) {
        lastApiFailureNoticeAt = now;
        alert(screenRestored
          ? "Couldn't reach the server, so that change wasn't saved. The screen is back to the last saved data. Check your connection and try again."
          : "Couldn't reach the server, so that change wasn't saved. The saved data will reload as soon as the connection is back. Check your connection and try again.");
      }
      if (e && typeof e === 'object') e.reported = true;
    }
    throw e;
  }
  if (!res.ok && (res.status === 401 || !init.quietFailure)) reportApiWriteFailure(res.clone());
  else if (res.ok && typeof handleApiWriteSaved === 'function') handleApiWriteSaved(url, init.body);
  return res;
};

const sessionChannel = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('sti_session_channel') : null;

if (sessionChannel) {
  sessionChannel.onmessage = (event) => {
    const data = event.data;
    if (data && data.type === 'NEW_LOGIN' && CURRENT_USER) {
      if (data.email.toLowerCase() === CURRENT_USER.email.toLowerCase() && data.instanceId !== CURRENT_INSTANCE_ID) {
        handleSessionTerminated('Your account was logged into from another window or tab.');
      }
    }
  };
}

window.addEventListener('storage', (e) => {
  if (e.key && e.key.startsWith('sti_active_instance_') && CURRENT_USER) {
    const userKey = 'sti_active_instance_' + CURRENT_USER.email.toLowerCase();
    if (e.key === userKey && e.newValue && e.newValue !== CURRENT_INSTANCE_ID) {
      handleSessionTerminated('Your account was logged into from another device or window.');
    }
  }
});

document.addEventListener('DOMContentLoaded', () => {
  restoreUserSession();
  const btnLogin = document.getElementById('btnLogin');
  btnLogin?.form?.addEventListener('submit', event => {
    event.preventDefault();
    handleLogin();
  });
  document.getElementById('toggleLoginPassword')?.addEventListener('click', () => {
    setLoginPasswordVisible(document.getElementById('loginPassword').type === 'password');
  });
});

function restoreUserSession() {
  try {
    const storedUserStr = localStorage.getItem('sti_auth_user');
    if (!storedUserStr) {
      document.documentElement.classList.remove('has-active-session');
      const loginPage = document.getElementById('loginPage');
      const appShell = document.getElementById('appShell');
      if (loginPage && appShell) {
        loginPage.classList.remove('hidden');
        loginPage.style.display = 'flex';
        appShell.style.display = 'none';
      }
      return false;
    }

    const user = JSON.parse(storedUserStr);
    if (!user || !user.email) return false;

    CURRENT_USER = user;
    activeSessionToken = localStorage.getItem('sti_session_token') || null;

    try {
      localStorage.setItem('sti_active_instance_' + user.email.toLowerCase(), CURRENT_INSTANCE_ID);
    } catch (e) {}

    document.documentElement.classList.add('has-active-session');
    const loginPage = document.getElementById('loginPage');
    const appShell = document.getElementById('appShell');
    if (loginPage && appShell) {
      loginPage.classList.add('hidden');
      loginPage.style.display = 'none';
      appShell.style.display = 'flex';
    }

    showSidebarUser();

    if (!IS_STANDALONE) refreshCsrfToken();
    startSessionHeartbeat();
    return true;
  } catch (e) {
    console.warn('Failed to restore user session:', e);
    return false;
  }
}

const SESSION_CHECK_MS = 30000;
function startSessionHeartbeat() {
  stopSessionHeartbeat();
  sessionHeartbeatTimer = setInterval(() => {
    if (document.visibilityState === 'visible') checkSessionStillValid();
  }, SESSION_CHECK_MS);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && sessionHeartbeatTimer) checkSessionStillValid();
});

async function checkSessionStillValid() {
  if (!CURRENT_USER) {
    stopSessionHeartbeat();
    return;
  }
  try {
    const res = await fetch('api/auth.php?check=1', {
      headers: { 'Accept': 'application/json' }
    });
    if (res.ok) {
      const data = await res.json();
      if (data.csrf_token) csrfToken = data.csrf_token;
      if (data.logged_in === false) {
        handleSessionTerminated(data.message || 'Your session has expired. Please log in again.');
      } else {
        askForOwnPasswordIfTemporary(data);
      }
    } else if (res.status === 401) {
      const data = await res.json().catch(() => ({}));
      if (data.code === 'SESSION_SUPERSEDED') {
        handleSessionTerminated(data.message || 'Your account was logged into from another device (e.g. phone). You have been logged out.');
      }
    }
  } catch (e) {
    if (typeof markServerReachable === 'function') markServerReachable(false);
  }
}

function stopSessionHeartbeat() {
  if (sessionHeartbeatTimer) {
    clearInterval(sessionHeartbeatTimer);
    sessionHeartbeatTimer = null;
  }
}

function setLoginPasswordVisible(visible) {
  const button = document.getElementById('toggleLoginPassword');
  document.getElementById('loginPassword').type = visible ? 'text' : 'password';
  button.title = visible ? 'Hide password' : 'Show password';
  button.setAttribute('aria-label', button.title);
}

function showSignInPage(clearUsername) {
  stopSessionHeartbeat();

  document.documentElement.classList.remove('has-active-session');
  try {
    localStorage.removeItem('sti_auth_user');
    localStorage.removeItem('sti_session_token');
    localStorage.removeItem('sti_active_page');
  } catch (e) {}
  clearCachedSchoolData();

  const menu = document.getElementById('userDropdownMenu');
  if (menu) menu.style.display = 'none';

  const appShell = document.getElementById('appShell');
  const loginPage = document.getElementById('loginPage');
  if (appShell && loginPage) {
    appShell.style.display = 'none';
    loginPage.style.display = 'flex';
    loginPage.classList.remove('hidden');
    if (clearUsername) document.getElementById('loginUsername').value = '';
    setLoginPasswordVisible(false);
    document.getElementById('loginPassword').value = '';
  }
}

function forgetSignedInUser() {
  if (CURRENT_USER?.email) {
    try {
      localStorage.removeItem('sti_active_instance_' + CURRENT_USER.email.toLowerCase());
    } catch (e) {}
  }
  CURRENT_USER = null;
  activeSessionToken = null;
}

function refreshRoleViews() {
  try { if (typeof renderGrid === 'function') renderGrid(); } catch (e) { console.warn('renderGrid err:', e); }
  try { if (typeof renderRoomTable === 'function') renderRoomTable(); } catch (e) {}
  try { if (typeof renderFacultyCards === 'function') renderFacultyCards(); } catch (e) {}
  try { if (typeof renderSubjectTable === 'function') renderSubjectTable(); } catch (e) {}
  try { if (typeof renderUserTable === 'function') renderUserTable(); } catch (e) {}
}

function showSidebarUser() {
  const uNameEl = document.querySelector('.sidebar-footer .user-name');
  if (uNameEl) uNameEl.textContent = CURRENT_USER.name;
  const avatarEl = document.querySelector('.sidebar-footer .avatar');
  if (avatarEl) avatarEl.textContent = CURRENT_USER.initials || 'ST';

  const uRoleEl = document.querySelector('.sidebar-footer .user-role');
  if (uRoleEl) uRoleEl.textContent = roleName(CURRENT_USER.role);
}

function handleSessionTerminated(noticeText) {
  showSignInPage(false);
  forgetSignedInUser();

  const errorEl = document.getElementById('loginError');
  const errorMsg = document.getElementById('loginErrorMsg');
  if (errorEl && errorMsg) {
    errorMsg.textContent = noticeText || 'Your account was logged in from another device/instance (e.g. phone). This session has been terminated.';
    errorEl.classList.add('show');
  }

  refreshRoleViews();
}

function completeLoginTransition(user, normalizedEmail, sessionToken) {
  CURRENT_USER = {
    name: user.name,
    email: normalizedEmail,
    role: user.role,
    initials: user.initials || nameInitials(user.name)
  };
  activeSessionToken = sessionToken || null;

  try {
    localStorage.setItem('sti_auth_user', JSON.stringify(CURRENT_USER));
    if (activeSessionToken) localStorage.setItem('sti_session_token', activeSessionToken);
    document.documentElement.classList.add('has-active-session');
    if (!localStorage.getItem('sti_active_page')) {
      localStorage.setItem('sti_active_page', homePageForRole(user.role));
    }
  } catch (e) {}

  try {
    localStorage.setItem('sti_active_instance_' + normalizedEmail, CURRENT_INSTANCE_ID);
    if (sessionChannel) {
      sessionChannel.postMessage({
        type: 'NEW_LOGIN',
        email: normalizedEmail,
        instanceId: CURRENT_INSTANCE_ID
      });
    }
  } catch (e) {}

  startSessionHeartbeat();

  showSidebarUser();

  refreshRoleViews();
  try { if (typeof renderSubjectDatalist === 'function') renderSubjectDatalist(); } catch (e) {}

  const openNavItem = document.querySelector('.nav-item.active');
  if (isNavItemBlockedForRole(openNavItem, user.role)) {
    window.switchPage(homePageForRole(user.role));
  } else {
    const mod = openNavItem.dataset.module;
    const aiToggle = document.getElementById('aiPanelToggle');
    if (aiToggle) aiToggle.hidden = !(mod === 'schedule' || mod === 'viewer');
  }

  const loginPage = document.getElementById('loginPage');
  const appShell = document.getElementById('appShell');

  loginPage.classList.add('hidden');
  appShell.style.display = 'flex';

  clearTimeout(loginHideTimer);
  loginHideTimer = setTimeout(() => {
    if (CURRENT_USER) loginPage.style.display = 'none';
  }, 500);
}

let loginHideTimer = null;

function isNavItemBlockedForRole(item, role) {
  if (!item) return true;
  const parentSection = item.closest && item.closest('.nav-section');
  return getComputedStyle(item).display === 'none'
    || (parentSection && getComputedStyle(parentSection).display === 'none')
    || (item.dataset.module === 'users' && role !== 'admin')
    || (item.dataset.module === 'schedule' && role === 'faculty');
}

async function syncUsersFromDB() {
  if (!CURRENT_USER) return;
  try {
    const res = await fetch('api/users.php');
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.data) && data.data.length > 0) {
        data.data.forEach(u => {
          const email = u.email.toLowerCase();
          const fullName = `${u.first_name} ${u.last_name}`.trim();
          const roleLabels = {
            'admin': roleName('admin'),
            'program-head': `${roleName('program-head')} – ${u.subject_role || 'General'}`,
            'faculty': `${roleName('faculty')} – ${u.subject_role || 'General'}`
          };
          const existingIdx = USERS.findIndex(existing => existing.email.toLowerCase() === email);
          if (existingIdx === -1) {
            USERS.push({
              name: fullName,
              email: email,
              role: u.role,
              roleLabel: roleLabels[u.role] || u.role,
              lastActive: 'Active',
              status: 'Online'
            });
          } else {
            USERS[existingIdx].name = fullName;
            USERS[existingIdx].role = u.role;
            USERS[existingIdx].roleLabel = roleLabels[u.role] || u.role;
          }

          if (!VALID_USERS[email]) {
            VALID_USERS[email] = {
              name: fullName,
              role: u.role,
              initials: nameInitials(fullName)
            };
          }

          if (u.role === 'faculty' || u.role === 'program-head') {
            if (!FACULTY.some(f => f.email.toLowerCase() === email)) {
              const colors = ['#25447A', '#2E7D5B', '#6C3483', '#C27A1A', '#2980B9', '#C0392B'];
              FACULTY.push({
                name: fullName,
                email: email,
                dept: u.subject_role || DEPARTMENTS[0],
                status: 'Full-time',
                maxLoad: 39,
                certificates: [],
                bg: colors[Math.floor(Math.random() * colors.length)]
              });
            }
          }
        });
        const onServer = new Set(data.data.map(u => u.email.toLowerCase()));
        USERS.splice(0, USERS.length, ...USERS.filter(u => onServer.has(u.email.toLowerCase())));
        try { if (typeof renderUserTable === 'function') renderUserTable(); } catch (e) {}
        try { if (typeof renderFacultyCards === 'function') renderFacultyCards(); } catch (e) {}
      }
    }
  } catch (err) {
  }
}

async function handleLogin() {
  const username = document.getElementById('loginUsername').value.trim().toLowerCase();
  const password = document.getElementById('loginPassword').value.trim();
  const btn = document.getElementById('btnLogin');
  const errorEl = document.getElementById('loginError');

  errorEl.classList.remove('show');

  if (!username || !password || !/^[a-z0-9._-]+$/.test(username)) {
    document.getElementById('loginErrorMsg').textContent = !username || !password
      ? 'Please enter your username and password.'
      : 'Use the part of your school email before @sti.edu.';
    errorEl.classList.add('show');
    return;
  }

  if (btn.classList.contains('loading')) return;
  btn.classList.add('loading');
  setLoginPasswordVisible(false);

  try {
    const res = await fetch('api/auth.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.success && data.user) {
      btn.classList.remove('loading');
      csrfToken = data.csrf_token || null;
      document.getElementById('loginPassword').value = '';
      completeLoginTransition(data.user, data.user.email, data.session_token);
      if (data.user.must_change_password && typeof requirePasswordChange === 'function') {
        requirePasswordChange(password);
        return;
      }
      syncUsersFromDB();
      loadServerState();
      return;
    }
    if (!IS_STANDALONE) {
      btn.classList.remove('loading');
      document.getElementById('loginErrorMsg').textContent = (data && data.message) || 'Unable to sign in right now. Please try again.';
      errorEl.classList.add('show');
      return;
    }
  } catch (apiErr) {
    if (!IS_STANDALONE) {
      btn.classList.remove('loading');
      document.getElementById('loginErrorMsg').textContent = 'Unable to reach the server. Please check your connection and try again.';
      errorEl.classList.add('show');
      return;
    }
  }

  setTimeout(() => {
    btn.classList.remove('loading');

    const normalizedEmail = username + '@sti.edu';
    const user = VALID_USERS[normalizedEmail];
    if (!user) {
      document.getElementById('loginErrorMsg').textContent = 'Account not found. Please contact an administrator.';
      errorEl.classList.add('show');
      return;
    }

    const expectedPassword = user.password || 'password';
    if (password !== expectedPassword) {
      document.getElementById('loginErrorMsg').textContent = 'Incorrect password entered.';
      errorEl.classList.add('show');
      return;
    }

    document.getElementById('loginPassword').value = '';
    completeLoginTransition(user, normalizedEmail, 'offline_' + CURRENT_INSTANCE_ID);
  }, 400);
}

window.logoutUser = function() {
  clearTimeout(loginHideTimer);
  const token = csrfToken;
  showSignInPage(true);

  try {
    fetch('api/auth.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token || '' },
      body: JSON.stringify({ action: 'logout' })
    }).catch(() => {});
  } catch (e) {}

  forgetSignedInUser();
  refreshRoleViews();
};
