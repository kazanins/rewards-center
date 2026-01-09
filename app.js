import {
  Interface,
  parseUnits,
  hexlify,
  keccak256,
  solidityPacked,
  toUtf8Bytes,
} from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/+esm";

const state = {
  provider: null,
  connectedProvider: null,
  account: null,
  manualDisconnect: false,
  permissionsGranted: null,
  accountPoller: null,
  providerListenerBound: false,
  stablecoin: null,
  actions: {
    creating: false,
    granting: false,
    minting: false,
  },
  messages: {
    create: "Awaiting input",
    grant: "Waiting for stablecoin",
    mint: "Awaiting issuer role",
  },
  lastTx: {
    create: null,
    grant: null,
    mint: null,
  },
};

const PROVIDER_POLL_MS = 250;
const PROVIDER_POLL_LIMIT = 12;
const ACCOUNT_POLL_MS = 1500;
const TEMPO_PROVIDER_REQUEST = "TEMPO_PROVIDER_REQUEST";
const TEMPO_PROVIDER_RESPONSE = "TEMPO_PROVIDER_RESPONSE";
const TIP20_FACTORY_ADDRESS = "0x20fc000000000000000000000000000000000000";
const TIP20_PREFIX = "20c000000000000000000000";
const DEFAULT_QUOTE_TOKEN = "0x20c0000000000000000000000000000000000001";
const DEFAULT_CURRENCY = "USD";
const DEFAULT_FEE_TOKEN = DEFAULT_QUOTE_TOKEN;

const tip20FactoryInterface = new Interface([
  "event TokenCreated(address indexed token,string name,string symbol,string currency,address quoteToken,address admin,bytes32 salt)",
  "function createToken(string name,string symbol,string currency,address quoteToken,address admin,bytes32 salt) external returns (address)",
  "function getTokenAddress(address sender,bytes32 salt) external view returns (address)",
]);

const tip20TokenInterface = new Interface([
  "function grantRole(bytes32 role,address account) external",
  "function mint(address to,uint256 amount) external",
]);

const elements = {
  connectButton: document.querySelector("[data-connect]"),
  disconnectButton: document.querySelector("[data-disconnect]"),
  copyButton: document.querySelector("[data-copy]"),
  status: document.querySelector("[data-status]"),
  address: document.querySelector("[data-address]"),
  addressRow: document.querySelector("[data-address-row]"),
  providerLabel: document.querySelector("[data-provider]"),
  createForm: document.querySelector("[data-create-form]"),
  stablecoinNameInput: document.querySelector("[data-stablecoin-name]"),
  stablecoinTickerInput: document.querySelector("[data-stablecoin-ticker]"),
  createButton: document.querySelector("[data-create]"),
  createStatus: document.querySelector("[data-create-status]"),
  stablecoinId: document.querySelector("[data-stablecoin-id]"),
  stablecoinTickerLabel: document.querySelector("[data-stablecoin-ticker-label]"),
  issuerAddress: document.querySelector("[data-issuer-address]"),
  issuerStablecoin: document.querySelector("[data-issuer-stablecoin]"),
  grantButton: document.querySelector("[data-grant]"),
  grantStatus: document.querySelector("[data-grant-status]"),
  mintForm: document.querySelector("[data-mint-form]"),
  mintAmountInput: document.querySelector("[data-mint-amount]"),
  mintButton: document.querySelector("[data-mint]"),
  mintStatus: document.querySelector("[data-mint-status]"),
  activity: document.querySelector("[data-activity]"),
  debugAccounts: document.querySelector("[data-debug-accounts]"),
  debugState: document.querySelector("[data-debug-state]"),
  debugAction: document.querySelector("[data-debug-action]"),
  debugOrigin: document.querySelector("[data-debug-origin]"),
  debugFrom: document.querySelector("[data-debug-from]"),
  debugProvider: document.querySelector("[data-debug-provider]"),
  debugConnection: document.querySelector("[data-debug-connection]"),
  debugUnlocked: document.querySelector("[data-debug-unlocked]"),
};

function detectProvider() {
  if (window.tempoWallet) return window.tempoWallet;
  if (window.ethereum) return window.ethereum;
  return null;
}

function truncateAddress(address) {
  if (!address) return "";
  const raw = typeof address === "string" ? address : String(address);
  return `${raw.slice(0, 6)}...${raw.slice(-4)}`;
}

function truncateValue(value) {
  if (!value) return "";
  if (value.length <= 14) return value;
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

function setMessage(key, message, txHash) {
  state.messages[key] = message;
  const target =
    key === "create"
      ? elements.createStatus
      : key === "grant"
        ? elements.grantStatus
        : elements.mintStatus;
  if (!target) return;
  target.textContent = message;
  if (txHash) {
    const spacer = document.createTextNode(" | ");
    const link = document.createElement("a");
    link.href = `https://explore.tempo.xyz/tx/${txHash}`;
    link.textContent = "TX";
    link.target = "_blank";
    link.rel = "noreferrer";
    target.append(spacer, link);
  }
}

function logActivity(message) {
  if (!elements.activity) return;
  const item = document.createElement("li");
  const text = document.createElement("span");
  const time = document.createElement("time");
  const stamp = new Date();
  time.textContent = stamp.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  text.textContent = message;
  item.append(text, time);
  elements.activity.prepend(item);
}

function logTxActivity(label, hash) {
  if (!elements.activity) return;
  const item = document.createElement("li");
  const text = document.createElement("span");
  const link = document.createElement("a");
  const time = document.createElement("time");
  const stamp = new Date();
  const explorerUrl = `https://explore.tempo.xyz/tx/${hash}`;
  time.textContent = stamp.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  text.textContent = `${label} `;
  link.href = explorerUrl;
  link.textContent = hash;
  link.target = "_blank";
  link.rel = "noreferrer";
  text.append(link);
  item.append(text, time);
  elements.activity.prepend(item);
}

function getPredictedTokenAddress(sender, salt) {
  const packed = solidityPacked(["address", "bytes32"], [sender, salt]);
  const hash = keccak256(packed).slice(2);
  const lowerBytes = hash.slice(0, 16);
  return `0x${TIP20_PREFIX}${lowerBytes}`.toLowerCase();
}

function getIssuerRoleHash() {
  return keccak256(toUtf8Bytes("ISSUER_ROLE"));
}

function findTokenCreatedLog(receipt) {
  if (!receipt?.logs) return null;
  for (const log of receipt.logs) {
    if (!log?.address) continue;
    if (log.address.toLowerCase() !== TIP20_FACTORY_ADDRESS.toLowerCase()) {
      continue;
    }
    try {
      const parsed = tip20FactoryInterface.parseLog(log);
      if (parsed?.name === "TokenCreated") {
        return parsed.args?.token || null;
      }
    } catch (error) {
      // Ignore non-matching logs.
    }
  }
  return null;
}

function getActiveProvider() {
  return state.connectedProvider || getProvider();
}

async function updateDebugStatus(actionLabel) {
  if (
    !elements.debugAccounts ||
    !elements.debugState ||
    !elements.debugAction ||
    !elements.debugOrigin ||
    !elements.debugFrom ||
    !elements.debugProvider ||
    !elements.debugConnection ||
    !elements.debugUnlocked
  ) {
    return;
  }
  const provider = getActiveProvider();
  if (!provider?.request) return;
  try {
    const accounts = await provider.request({ method: "eth_accounts" });
    elements.debugAccounts.textContent = accounts?.length ? accounts.join(", ") : "—";
  } catch (error) {
    elements.debugAccounts.textContent = "error";
  }
  elements.debugState.textContent = state.account || "—";
  elements.debugAction.textContent = actionLabel || "—";
  elements.debugOrigin.textContent = window.location.origin;
  elements.debugFrom.textContent = "—";
  elements.debugProvider.textContent =
    provider === window.tempoWallet ? "tempoWallet" : "ethereum";
  elements.debugConnection.textContent = "—";
  elements.debugUnlocked.textContent = "—";

  try {
    const debugConnection = await provider.request({
      method: "tempo_debugConnectedAccounts",
    });
    if (!debugConnection) return;
    const allowed = Array.isArray(debugConnection.allowedAccounts)
      ? debugConnection.allowedAccounts.join(", ")
      : "—";
    elements.debugConnection.textContent = `${
      debugConnection.origin || "—"
    } | ${allowed} | selected=${debugConnection.selectedAccount || "—"} | allowed=${
      debugConnection.isSelectedAllowed ? "yes" : "no"
    }`;
  } catch (error) {
    elements.debugConnection.textContent = "not available";
  }

  try {
    const unlocked = await provider.request({ method: "tempo_isUnlocked" });
    elements.debugUnlocked.textContent = unlocked?.unlocked ? "yes" : "no";
  } catch (error) {
    elements.debugUnlocked.textContent = "not available";
  }
}

async function callContract({ to, data }) {
  const provider = getActiveProvider();
  if (!provider?.request) throw new Error("No provider available");
  return provider.request({ method: "eth_call", params: [{ to, data }, "latest"] });
}

async function sendTransaction({ to, data, value }) {
  const provider = getActiveProvider();
  if (!provider?.request) throw new Error("No provider available");
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  await updateDebugStatus("sendTransaction");
  await new Promise((resolve) => setTimeout(resolve, 250));
  const connected = await provider.request({ method: "eth_accounts" });
  const from = connected?.[0] || accounts?.[0];
  if (!from) throw new Error("No connected account");
  if (from !== state.account) {
    state.account = from;
    updateUI();
  }
  elements.debugFrom.textContent = from;
  return provider.request({
    method: "eth_sendTransaction",
    params: [
      {
        from,
        to,
        data,
        value,
        feeToken: DEFAULT_FEE_TOKEN,
      },
    ],
  });
}

async function waitForReceipt(hash, { timeoutMs = 60000, pollMs = 1500 } = {}) {
  const provider = getActiveProvider();
  if (!provider?.request) return null;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const receipt = await provider.request({
        method: "eth_getTransactionReceipt",
        params: [hash],
      });
      if (receipt) return receipt;
    } catch (error) {
      if (
        error instanceof Error &&
        typeof error.message === "string" &&
        error.message.toLowerCase().includes("unsupported method")
      ) {
        return null;
      }
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return null;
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
    elements.createButton.disabled = true;
    elements.grantButton.disabled = true;
    elements.mintButton.disabled = true;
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
    elements.connectButton.textContent = "Connected";
    elements.connectButton.disabled = true;
    elements.disconnectButton.hidden = false;
  } else {
    elements.status.textContent = "Not connected";
    elements.addressRow.hidden = true;
    elements.addressRow.style.display = "none";
    elements.address.textContent = "—";
    elements.connectButton.textContent = "Connect Wallet";
    elements.connectButton.disabled = false;
    elements.disconnectButton.hidden = true;
  }

  const hasStablecoin = Boolean(state.stablecoin?.id);
  const connected = Boolean(state.account);

  elements.createButton.disabled = !connected || state.actions.creating;
  elements.grantButton.disabled =
    !connected || !hasStablecoin || state.actions.granting;
  elements.mintButton.disabled =
    !connected || !hasStablecoin || state.actions.minting;

  if (state.stablecoin?.id) {
    elements.stablecoinId.textContent = "";
    const link = document.createElement("a");
    link.href = `https://explore.tempo.xyz/token/${state.stablecoin.id}`;
    link.textContent = truncateValue(state.stablecoin.id);
    link.target = "_blank";
    link.rel = "noreferrer";
    link.title = state.stablecoin.id;
    elements.stablecoinId.append(link);
  } else {
    elements.stablecoinId.textContent = "—";
  }
  elements.stablecoinTickerLabel.textContent =
    state.stablecoin?.ticker || "—";
  elements.issuerAddress.textContent = state.account
    ? truncateAddress(state.account)
    : "—";
  elements.issuerStablecoin.textContent = state.stablecoin?.id
    ? `${state.stablecoin.ticker || "—"} · ${truncateValue(state.stablecoin.id)}`
    : "—";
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

function resetWorkflow() {
  state.stablecoin = null;
  setMessage("create", state.account ? "Ready for input" : "Connect wallet to continue");
  setMessage("grant", "Waiting for stablecoin");
  setMessage("mint", "Awaiting issuer role");
  if (elements.mintAmountInput) elements.mintAmountInput.value = "";
}

async function connectWallet() {
  if (!getProvider()) {
    listenForProvider();
    syncProvider();
  }
  if (!getProvider()) return;

  try {
    const provider = getProvider();
    state.manualDisconnect = false;
    if (provider.request) {
      try {
        await provider.request({
          method: "wallet_requestPermissions",
          params: [{ eth_accounts: {} }],
        });
      } catch (error) {
        if (!handleProviderUnavailable(error)) {
          console.error("Permission request failed", error);
        }
      }
    }
    const accounts = await provider.request({
      method: "eth_requestAccounts",
    });
    state.account = accounts?.[0] || null;
    if (state.account) {
      state.connectedProvider = provider;
    }
    setMessage("create", state.account ? "Ready for input" : "Connect wallet to continue");
    updateUI();
    if (state.account) {
      logActivity("Wallet connected.");
    }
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
  if (!nextAccount) resetWorkflow();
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
      resetWorkflow();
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
  state.connectedProvider = null;
  resetWorkflow();
  updateUI();
  stopAccountPolling();
  logActivity("Wallet disconnected.");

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

async function createStablecoin(event) {
  event.preventDefault();
  if (state.connectedProvider?.request) {
    try {
      const unlocked = await state.connectedProvider.request({
        method: "tempo_isUnlocked",
      });
      if (unlocked && !unlocked.unlocked) {
        setMessage("create", "Unlock wallet to continue");
        return;
      }
    } catch (error) {
      // Ignore if method is unavailable.
    }
  }
  if (!state.account) {
    await connectWallet();
    if (!state.account) {
      setMessage("create", "Connect wallet to continue");
      return;
    }
  }
  await updateDebugStatus("createStablecoin");

  const name = elements.stablecoinNameInput.value.trim();
  const ticker = elements.stablecoinTickerInput.value.trim().toUpperCase();

  if (!name || !ticker) {
    setMessage("create", "Add name and ticker");
    return;
  }

  state.actions.creating = true;
  setMessage("create", "Awaiting wallet confirmation");
  updateUI();
  logActivity(`Creating ${name} (${ticker}).`);

  try {
    const salt = hexlify(crypto.getRandomValues(new Uint8Array(32)));
    const stablecoinId = getPredictedTokenAddress(state.account, salt);

    const createData = tip20FactoryInterface.encodeFunctionData("createToken", [
      name,
      ticker,
      DEFAULT_CURRENCY,
      DEFAULT_QUOTE_TOKEN,
      state.account,
      salt,
    ]);

    const hash = await sendTransaction({
      to: TIP20_FACTORY_ADDRESS,
      data: createData,
    });

    state.stablecoin = {
      id: stablecoinId,
      name,
      ticker,
    };

    state.lastTx.create = hash;
    setMessage("create", "Stablecoin submitted");
    logTxActivity("Transaction submitted:", hash);

    const receipt = await waitForReceipt(hash);
    const createdToken = findTokenCreatedLog(receipt);
    if (createdToken) {
      state.stablecoin.id = createdToken;
    }
    if (receipt?.status === "0x1" || receipt?.status === 1) {
      setMessage("create", "Stablecoin created", state.lastTx.create);
      setMessage("grant", "Ready to grant issuer role");
      logActivity(
        `Stablecoin created: ${truncateValue(state.stablecoin.id || stablecoinId)}.`
      );
    } else if (receipt === null) {
      setMessage("create", "Submitted. Confirm in explorer.", state.lastTx.create);
    } else {
      setMessage("create", "Transaction pending");
    }
  } catch (error) {
    console.error("Create stablecoin failed", error);
    setMessage("create", "Create request failed");
    logActivity("Stablecoin creation failed.");
  } finally {
    state.actions.creating = false;
    updateUI();
  }
}

async function grantIssuerRole() {
  if (state.connectedProvider?.request) {
    try {
      const unlocked = await state.connectedProvider.request({
        method: "tempo_isUnlocked",
      });
      if (unlocked && !unlocked.unlocked) {
        setMessage("grant", "Unlock wallet to continue");
        return;
      }
    } catch (error) {
      // Ignore if method is unavailable.
    }
  }
  if (!state.account) {
    await connectWallet();
    if (!state.account) {
      setMessage("grant", "Connect wallet to continue");
      return;
    }
  }
  await updateDebugStatus("grantIssuerRole");

  if (!state.stablecoin?.id) {
    setMessage("grant", "Create a stablecoin first");
    return;
  }

  state.actions.granting = true;
  setMessage("grant", "Awaiting wallet confirmation");
  updateUI();
  logActivity("Requesting issuer role grant.");

  try {
    const grantData = tip20TokenInterface.encodeFunctionData("grantRole", [
      getIssuerRoleHash(),
      state.account,
    ]);

    const hash = await sendTransaction({
      to: state.stablecoin.id,
      data: grantData,
    });

    state.lastTx.grant = hash;
    setMessage("grant", "Issuer role submitted");
    logTxActivity("Issuer role tx:", hash);

    const receipt = await waitForReceipt(hash);
    if (receipt?.status === "0x1" || receipt?.status === 1) {
      setMessage("grant", "Issuer role granted", state.lastTx.grant);
      setMessage("mint", "Ready to mint");
      logActivity("Issuer role granted.");
    } else if (receipt === null) {
      setMessage("grant", "Submitted. Confirm in explorer.", state.lastTx.grant);
    } else {
      setMessage("grant", "Transaction pending");
    }
  } catch (error) {
    console.error("Grant issuer role failed", error);
    setMessage("grant", "Grant request failed");
    logActivity("Issuer role grant failed.");
  } finally {
    state.actions.granting = false;
    updateUI();
  }
}

async function mintStablecoins(event) {
  event.preventDefault();
  if (state.connectedProvider?.request) {
    try {
      const unlocked = await state.connectedProvider.request({
        method: "tempo_isUnlocked",
      });
      if (unlocked && !unlocked.unlocked) {
        setMessage("mint", "Unlock wallet to continue");
        return;
      }
    } catch (error) {
      // Ignore if method is unavailable.
    }
  }
  if (!state.account) {
    await connectWallet();
    if (!state.account) {
      setMessage("mint", "Connect wallet to continue");
      return;
    }
  }
  await updateDebugStatus("mintStablecoins");

  if (!state.stablecoin?.id) {
    setMessage("mint", "Create a stablecoin first");
    return;
  }

  const amount = Number(elements.mintAmountInput.value);
  if (!Number.isFinite(amount) || amount <= 0) {
    setMessage("mint", "Enter a valid amount");
    return;
  }

  state.actions.minting = true;
  setMessage("mint", "Awaiting wallet confirmation");
  updateUI();
  logActivity(`Minting ${amount} ${state.stablecoin.ticker || "units"}.`);

  try {
    const mintData = tip20TokenInterface.encodeFunctionData("mint", [
      state.account,
      parseUnits(String(amount), 6),
    ]);

    const hash = await sendTransaction({
      to: state.stablecoin.id,
      data: mintData,
    });

    state.lastTx.mint = hash;
    setMessage("mint", "Mint submitted");
    logTxActivity("Mint tx:", hash);

    const receipt = await waitForReceipt(hash);
    if (receipt?.status === "0x1" || receipt?.status === 1) {
      setMessage("mint", "Mint confirmed", state.lastTx.mint);
      logActivity("Mint successful.");
    } else if (receipt === null) {
      setMessage("mint", "Submitted. Confirm in explorer.", state.lastTx.mint);
    } else {
      setMessage("mint", "Transaction pending");
    }
  } catch (error) {
    console.error("Mint failed", error);
    setMessage("mint", "Mint request failed");
    logActivity("Mint failed.");
  } finally {
    state.actions.minting = false;
    updateUI();
  }
}

function init() {
  syncProvider();
  listenForProvider();
  elements.connectButton.addEventListener("click", connectWallet);
  elements.disconnectButton.addEventListener("click", disconnectWallet);
  elements.copyButton.addEventListener("click", copyAddress);
  elements.createForm.addEventListener("submit", createStablecoin);
  elements.grantButton.addEventListener("click", grantIssuerRole);
  elements.mintForm.addEventListener("submit", mintStablecoins);
  elements.stablecoinTickerInput.addEventListener("input", (event) => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  });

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
  updateUI();
  updateDebugStatus("init");
}

init();
