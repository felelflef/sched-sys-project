// authentication & user session handlers

// unique ID for this specific browser instance/tab
const CURRENT_INSTANCE_ID = 'inst_' + Math.random().toString(36).substring(2, 12) + '_' + Date.now();
let sessionHeartbeatTimer = null;
let activeSessionToken = null;
let csrfToken = null;
let lastApiFailureNoticeAt = 0;

// the local demo login only exists when the page is opened directly from disk.
const IS_STANDALONE = window.location.protocol === 'file:';
const nativeFetch = window.fetch.bind(window);

// asks api/auth.php?check=1 for a fresh csrf token (sent with every write) and checks for a temporary password
async function refreshCsrfToken() {
  try {
    const res = await nativeFetch('api/auth.php?check=1', { headers: { 'Accept': 'application/json' } });
    const data = await res.json();
    if (data.csrf_token) csrfToken = data.csrf_token;
    askForOwnPasswordIfTemporary(data);
  } catch (e) {
    // the heartbeat retries while the user stays signed in
  }
}

// a signed-in account still on its temporary password (emailed or from a file) is asked for its own, including after
// a page reload: the server refuses everything else until then
function askForOwnPasswordIfTemporary(check) {
  if (check && check.logged_in && check.user && check.user.must_change_password && CURRENT_USER && typeof requirePasswordChange === 'function') {
    requirePasswordChange();
  }
}

// runs when the server refuses a save: a 401 means signed out, otherwise reload the real data so the screen matches the database
async function reportApiWriteFailure(res) {
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    handleSessionTerminated(data.message || 'Your session has expired. Please log in again.');
    return;
  }
  // screens update before the server answers, so a refused change is rolled back here
  if (typeof loadServerState === 'function') loadServerState();
  if (typeof syncUsersFromDB === 'function') syncUsersFromDB();
  const now = Date.now();
  if (now - lastApiFailureNoticeAt < 5000) return;
  lastApiFailureNoticeAt = now;
  alert(`That change wasn't saved, so the latest saved data has been reloaded.\n\n${data.message || data.error || `HTTP ${res.status}`}`);
}

// adds the CSRF token to API writes and makes rejected saves visible.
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
    // screens update before saving, so the change is taken back off the screen and the user is told plainly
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
  // quietFailure means the caller shows the error itself; an expired session is still handled here
  if (!res.ok && (res.status === 401 || !init.quietFailure)) reportApiWriteFailure(res.clone());
  else if (res.ok && typeof handleApiWriteSaved === 'function') handleApiWriteSaved(url, init.body);
  return res;
};

// cross-tab broadcast channel for local multi-instance coordination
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

// storage event listener for cross-tab session displacement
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
  if (btnLogin) btnLogin.addEventListener('click', handleLogin);

  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    loginForm.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleLogin();
    });
  }
});

// on page load: restores the signed-in user saved in localStorage, or shows the sign-in page if there is none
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

    // refresh active instance key for this refreshed tab to maintain ownership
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

// the session is checked every 30 seconds while the tab is in view, and right away when the user comes back to it.
// saves are refused straight away if the session ended or the account signed in elsewhere, so nothing waits on this.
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

// heartbeat: asks api/auth.php?check=1 if this session is still the active one and signs out if it was replaced or expired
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
    // no answer at all: show that the server can't be reached (it keeps retrying until it can)
    if (typeof markServerReachable === 'function') markServerReachable(false);
  }
}

function stopSessionHeartbeat() {
  if (sessionHeartbeatTimer) {
    clearInterval(sessionHeartbeatTimer);
    sessionHeartbeatTimer = null;
  }
}

// signing out, by choice or because the session ended: the saved session is cleared and the sign-in page shown.
// clearEmail also empties the email field (signing out by choice).
function showSignInPage(clearEmail) {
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
    if (clearEmail) document.getElementById('loginEmail').value = '';
    document.getElementById('loginPassword').value = '';
  }
}

// this tab stops being the account's active one, and nobody is signed in
function forgetSignedInUser() {
  if (CURRENT_USER?.email) {
    try {
      localStorage.removeItem('sti_active_instance_' + CURRENT_USER.email.toLowerCase());
    } catch (e) {}
  }
  CURRENT_USER = null;
  activeSessionToken = null;
}

// every page that depends on who is signed in is drawn again
function refreshRoleViews() {
  try { if (typeof renderGrid === 'function') renderGrid(); } catch (e) { console.warn('renderGrid err:', e); }
  try { if (typeof renderRoomTable === 'function') renderRoomTable(); } catch (e) {}
  try { if (typeof renderFacultyCards === 'function') renderFacultyCards(); } catch (e) {}
  try { if (typeof renderSubjectTable === 'function') renderSubjectTable(); } catch (e) {}
  try { if (typeof renderUserTable === 'function') renderUserTable(); } catch (e) {}
}

// the signed-in person's name, initials and role at the foot of the sidebar
function showSidebarUser() {
  const uNameEl = document.querySelector('.sidebar-footer .user-name');
  if (uNameEl) uNameEl.textContent = CURRENT_USER.name;
  const avatarEl = document.querySelector('.sidebar-footer .avatar');
  if (avatarEl) avatarEl.textContent = CURRENT_USER.initials || 'ST';

  const uRoleEl = document.querySelector('.sidebar-footer .user-role');
  if (uRoleEl) uRoleEl.textContent = roleName(CURRENT_USER.role);
}

// signs the user out locally and shows the reason on the sign-in page (session expired or opened on another device)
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

// after a good sign-in: saves the user, hides the sign-in page, starts the heartbeat and loads the school data from the server
function completeLoginTransition(user, normalizedEmail, sessionToken) {
  CURRENT_USER = {
    name: user.name,
    email: normalizedEmail,
    role: user.role,
    initials: user.initials || nameInitials(user.name)
  };
  activeSessionToken = sessionToken || null;

  // persist authenticated user session to localStorage
  try {
    localStorage.setItem('sti_auth_user', JSON.stringify(CURRENT_USER));
    if (activeSessionToken) localStorage.setItem('sti_session_token', activeSessionToken);
    document.documentElement.classList.add('has-active-session');
    if (!localStorage.getItem('sti_active_page')) {
      localStorage.setItem('sti_active_page', homePageForRole(user.role));
    }
  } catch (e) {}

  // track active instance for this user account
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

  // start polling to detect if another instance (e.g. phone) logs in
  startSessionHeartbeat();

  showSidebarUser();

  // refresh all role-dependent modules according to CURRENT_USER permissions
  refreshRoleViews();
  try { if (typeof renderSubjectDatalist === 'function') renderSubjectDatalist(); } catch (e) {}

  // a new sign-in never opens on a page this role can't use, such as the previous user's user management
  const openNavItem = document.querySelector('.nav-item.active');
  if (!openNavItem || getComputedStyle(openNavItem).display === 'none' || (openNavItem.dataset.module === 'users' && user.role !== 'admin')
    || (openNavItem.dataset.module === 'schedule' && user.role === 'faculty')) {
    window.switchPage(homePageForRole(user.role));
  }

  // transition: fade out login, reveal dashboard
  const loginPage = document.getElementById('loginPage');
  const appShell = document.getElementById('appShell');

  loginPage.classList.add('hidden');
  appShell.style.display = 'flex';

  setTimeout(() => {
    loginPage.style.display = 'none';
  }, 500);
}

// loads the accounts from api/users.php into FACULTY and the user list, so screens show what the database has
async function syncUsersFromDB() {
  // nobody signed in yet: the list needs a session, so it loads after sign-in instead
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
                maxLoad: 30,
                certificates: [],
                bg: colors[Math.floor(Math.random() * colors.length)]
              });
            }
          }
        });
        // built-in demo accounts with no account in the database are dropped, so the list matches the server
        const onServer = new Set(data.data.map(u => u.email.toLowerCase()));
        USERS.splice(0, USERS.length, ...USERS.filter(u => onServer.has(u.email.toLowerCase())));
        try { if (typeof renderUserTable === 'function') renderUserTable(); } catch (e) {}
        try { if (typeof renderFacultyCards === 'function') renderFacultyCards(); } catch (e) {}
      }
    }
  } catch (err) {
    // offline: keep the accounts already on screen
  }
}

// sign-in form: posts email and password to api/auth.php, then finishes the sign-in or shows why it failed
async function handleLogin() {
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value.trim();
  const btn = document.getElementById('btnLogin');
  const errorEl = document.getElementById('loginError');

  // hide previous errors
  errorEl.classList.remove('show');

  // basic validation
  if (!email || !password) {
    document.getElementById('loginErrorMsg').textContent = 'Please enter both email and password.';
    errorEl.classList.add('show');
    return;
  }

  // one sign-in at a time: Enter fires both the key handler and the form's submit button, and two
  // sign-ins at once leave the browser holding a session the server has already replaced
  if (btn.classList.contains('loading')) return;
  btn.classList.add('loading');
  const normalizedEmail = email.toLowerCase();

  // 1. try real database authentication via API
  try {
    const res = await fetch('api/auth.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: normalizedEmail, password })
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.success && data.user) {
      btn.classList.remove('loading');
      csrfToken = data.csrf_token || null;
      completeLoginTransition(data.user, normalizedEmail, data.session_token);
      // a temporary password is replaced first; the data loads once the new password is saved
      if (data.user.must_change_password && typeof requirePasswordChange === 'function') {
        document.getElementById('loginPassword').value = '';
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

  // 2. local demo accounts, only when opened directly from disk (file://)
  setTimeout(() => {
    btn.classList.remove('loading');

    // accept any @sti.edu email
    if (!normalizedEmail.endsWith('@sti.edu')) {
      document.getElementById('loginErrorMsg').textContent = 'Access restricted to @sti.edu accounts only.';
      errorEl.classList.add('show');
      return;
    }

    // verify account exists
    const user = VALID_USERS[normalizedEmail];
    if (!user) {
      document.getElementById('loginErrorMsg').textContent = 'Account not found. Please contact an administrator.';
      errorEl.classList.add('show');
      return;
    }

    // verify password (default 'password' if not set)
    const expectedPassword = user.password || 'password';
    if (password !== expectedPassword) {
      document.getElementById('loginErrorMsg').textContent = 'Incorrect password entered.';
      errorEl.classList.add('show');
      return;
    }

    completeLoginTransition(user, normalizedEmail, 'offline_' + CURRENT_INSTANCE_ID);
  }, 400);
}

// sign out: shows the sign-in page, tells api/auth.php to end the session and clears the saved user
window.logoutUser = function() {
  showSignInPage(true);

  // invalidate session on server
  try {
    fetch('api/auth.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' })
    }).catch(() => {});
  } catch (e) {}

  // reset state and re-render safe defaults
  forgetSignedInUser();
  refreshRoleViews();
};
