const ENDPOINT_KEY = "qa-audit-api-url";
const TOKEN_KEY = "qa-audit-session-token";

export function getEndpoint() {
  return localStorage.getItem(ENDPOINT_KEY) || "";
}

export function setEndpoint(value) {
  localStorage.setItem(ENDPOINT_KEY, value.trim());
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(value) {
  localStorage.setItem(TOKEN_KEY, value);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export function validEndpoint(value) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(value.trim());
}

export async function request(action, data = {}, token = getToken()) {
  const endpoint = getEndpoint();
  if (!validEndpoint(endpoint)) throw new Error("Set a valid Google Apps Script Web App URL in Backend connection.");
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, token, ...data }),
      redirect: "follow"
    });
  } catch (error) {
    throw new Error(`Backend unavailable: ${error.message}`);
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Backend response was not JSON. Check the Apps Script deployment URL and access setting.");
  }
  if (!response.ok || result.ok !== true) throw new Error(result.error || `Backend request failed (${response.status}).`);
  return result;
}
