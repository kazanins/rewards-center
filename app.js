const state = {
  provider: null,
  account: null,
  manualDisconnect: false,
  permissionsGranted: null,
  accountPoller: null,
  providerListenerBound: false,
};

const PROVIDER_POLL_MS = 250;
const PROVIDER_POLL_LIMIT = 12;
const ACCOUNT_POLL_MS = 1500;
const TEMPO_PROVIDER_REQUEST = "TEMPO_PROVIDER_REQUEST";
const TEMPO_PROVIDER_RESPONSE = "TEMPO_PROVIDER_RESPONSE";

const elements = {
  connectButton: document.querySelector("[data-connect]"),
  disconnectButton: document.querySelector("[data-disconnect]"),
  copyButton: document.querySelector("[data-copy]"),
  status: document.querySelector("[data-status]"),
  address: document.querySelector("[data-address]"),
  addressRow: document.querySelector("[data-address-row]"),
  providerLabel: document.querySelector("[data-provider]"),
};

function detectProvider() {
  if (window.tempoWallet) return window.tempoWallet;
  if (window.ethereum) return window.ethereum;
  return null;
}

function truncateAddress(address) {
  if (!address) return "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function updateUI() {
  if (!state.provider) {
    elements.status.textContent = "No provider detected";
    elements.connectButton.disabled = true;
    elements.disconnectButton.hidden = true;
    elements.addressRow.hidden = true;
    elements.addressRow.style.display = "none";
    elements.address.textContent = "—";
    elements.providerLabel.textContent = "Provider: not detected";
    return;
  }

  elements.providerLabel.textContent =
    state.provider === window.tempoWallet
      ? "Provider: Tempo Wallet"
      : "Provider: Ethereum";

  if (state.account) {
    elements.status.textContent = "Connected";
    elements.addressRow.hidden = false;
    elements.addressRow.style.display = "flex";
    elements.address.textContent = truncateAddress(state.account);
    elements.connectButton.textContent = "Wallet Connected";
    elements.connectButton.disabled = true;
    elements.disconnectButton.hidden = false;
  } else {
    elements.status.textContent = "Not connected";
    elements.addressRow.hidden = true;
    elements.addressRow.style.display = "none";
    elements.address.textContent = "—";
    elements.connectButton.textContent = "Connect Tempo Wallet";
    elements.connectButton.disabled = false;
    elements.disconnectButton.hidden = true;
  }
}

function syncProvider() {
  const detected = detectProvider();
  if (detected !== state.provider) {
    state.provider = detected;
  }
  updateUI();
}

function getProvider() {
  const detected = detectProvider();
  if (detected !== state.provider) {
    state.provider = detected;
    updateUI();
  }
  return state.provider;
}

function listenForProvider() {
  if (!state.providerListenerBound) {
    window.addEventListener("ethereum#initialized", syncProvider, { once: true });
    window.addEventListener("load", syncProvider, { once: true });
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.type !== TEMPO_PROVIDER_RESPONSE) return;
      if (!data.payload || typeof data.payload.id !== "string") return;
      syncProvider();
    });
    state.providerListenerBound = true;
  }

  window.postMessage({ type: TEMPO_PROVIDER_REQUEST }, "*");

  let attempts = 0;
  const poller = setInterval(() => {
    attempts += 1;
    syncProvider();
    if (state.provider || attempts >= PROVIDER_POLL_LIMIT) {
      clearInterval(poller);
    }
  }, PROVIDER_POLL_MS);
}

async function connectWallet() {
  if (!getProvider()) {
    listenForProvider();
    syncProvider();
  }
  if (!getProvider()) return;

  try {
    state.manualDisconnect = false;
    if (state.provider.request) {
      try {
        await state.provider.request({
          method: "wallet_requestPermissions",
          params: [{ eth_accounts: {} }],
        });
      } catch (error) {
        if (!handleProviderUnavailable(error)) {
          console.error("Permission request failed", error);
        }
      }
    }
    const accounts = await state.provider.request({
      method: "eth_requestAccounts",
    });
    state.account = accounts?.[0] || null;
    updateUI();
  } catch (error) {
    if (!handleProviderUnavailable(error)) {
      console.error("Wallet connection failed", error);
    }
    elements.status.textContent = "Connection cancelled";
  }
}

function handleAccountsChanged(accounts) {
  const nextAccount = accounts?.[0] || null;
  if (nextAccount) state.manualDisconnect = false;
  if (state.manualDisconnect && nextAccount) return;
  state.account = nextAccount;
  updateUI();
}

function startAccountPolling() {
  if (state.accountPoller) return;
  state.accountPoller = setInterval(refreshAccounts, ACCOUNT_POLL_MS);
}

function stopAccountPolling() {
  if (!state.accountPoller) return;
  clearInterval(state.accountPoller);
  state.accountPoller = null;
}

function hasEthAccountsPermission(permissions) {
  if (!Array.isArray(permissions)) return false;
  return permissions.some(
    (permission) => permission?.parentCapability === "eth_accounts"
  );
}

function isExtensionInvalidated(error) {
  return (
    error instanceof Error &&
    typeof error.message === "string" &&
    error.message.toLowerCase().includes("extension context invalidated")
  );
}

function isMessageChannelClosed(error) {
  return (
    error instanceof Error &&
    typeof error.message === "string" &&
    error.message
      .toLowerCase()
      .includes("message channel closed before a response was received")
  );
}

function handleProviderUnavailable(error) {
  if (!isExtensionInvalidated(error) && !isMessageChannelClosed(error)) {
    return false;
  }
  state.provider = null;
  state.account = null;
  state.permissionsGranted = null;
  stopAccountPolling();
  updateUI();
  listenForProvider();
  return true;
}

async function refreshPermissions() {
  const provider = getProvider();
  if (!provider?.request) return false;

  try {
    const permissions = await provider.request({
      method: "wallet_getPermissions",
    });
    const granted = hasEthAccountsPermission(permissions);
    state.permissionsGranted = granted;
    if (!granted) {
      state.manualDisconnect = true;
      state.account = null;
      updateUI();
      stopAccountPolling();
    } else {
      startAccountPolling();
    }
    return granted;
  } catch (error) {
    if (!handleProviderUnavailable(error)) {
      console.error("Permission check failed", error);
    }
    return false;
  }
}

async function refreshAccounts() {
  if (state.manualDisconnect) return;
  const provider = getProvider();
  if (!provider?.request) return;

  try {
    const allowed = await refreshPermissions();
    if (!allowed) return;
    const accounts = await provider.request({ method: "eth_accounts" });
    handleAccountsChanged(accounts);
  } catch (error) {
    if (!handleProviderUnavailable(error)) {
      console.error("Account refresh failed", error);
    }
  }
}

async function disconnectWallet() {
  state.manualDisconnect = true;
  state.account = null;
  updateUI();
  stopAccountPolling();

  const provider = getProvider();
  if (!provider?.request) return;

  try {
    await provider.request({
      method: "wallet_revokePermissions",
      params: [{ eth_accounts: {} }],
    });
  } catch (error) {
    if (!handleProviderUnavailable(error)) {
      console.error("Permission revoke failed", error);
    }
  } finally {
    refreshAccounts();
  }
}

async function copyAddress() {
  if (!state.account) return;

  try {
    await navigator.clipboard.writeText(state.account);
    elements.status.textContent = "Address copied";
    setTimeout(updateUI, 1200);
  } catch (error) {
    console.error("Copy failed", error);
    elements.status.textContent = "Copy failed";
  }
}

function init() {
  syncProvider();
  listenForProvider();
  elements.connectButton.addEventListener("click", connectWallet);
  elements.disconnectButton.addEventListener("click", disconnectWallet);
  elements.copyButton.addEventListener("click", copyAddress);
  [window.ethereum, window.tempoWallet].forEach((provider) => {
    if (!provider?.on) return;
    provider.on("accountsChanged", handleAccountsChanged);
    provider.on("disconnect", disconnectWallet);
  });
  window.addEventListener("focus", refreshAccounts);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshAccounts();
  });
  refreshPermissions();
  startAccountPolling();
}

init();
