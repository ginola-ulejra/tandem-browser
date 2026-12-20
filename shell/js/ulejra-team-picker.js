// Issue #7: "Chat as" in the Ulejra chat panel. A business with a team of agents picks which one
// the assistant answers as; the choice is kept in the app's config and checked by the server on
// every message. Shown only when the account has more than one agent that can chat.
(function () {
  const apiBase = () =>
    window.tandemApi?.baseUrl?.() || window.__TANDEM_API_BASE__ || 'http://127.0.0.1:8765';
  const MAIN = '';

  async function load(picker, select, status) {
    let body;
    try {
      const res = await fetch(`${apiBase()}/integrations/ulejra/team`);
      body = res.ok ? await res.json() : null;
    } catch {
      body = null;
    }
    const agents = Array.isArray(body?.agents) ? body.agents : [];
    if (agents.length < 2) {
      picker.hidden = true;
      return;
    }
    const creator = agents.find((agent) => agent.role === 'creator');
    select.replaceChildren(
      ...agents.map((agent) => {
        const option = document.createElement('option');
        option.value = agent === creator ? MAIN : agent.id;
        option.textContent = agent.title ? `${agent.agentName} (${agent.title})` : agent.agentName;
        return option;
      }),
    );
    select.value = body.selected && body.selected !== creator?.id ? body.selected : MAIN;
    status.textContent = '';
    picker.hidden = false;
  }

  async function choose(select, status) {
    select.disabled = true;
    status.textContent = 'Saving…';
    try {
      const res = await fetch(`${apiBase()}/integrations/ulejra/team/select`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: select.value === MAIN ? null : select.value }),
      });
      status.textContent = res.ok ? '' : 'Could not switch the agent. Try again.';
    } catch {
      status.textContent = 'Could not switch the agent. Try again.';
    } finally {
      select.disabled = false;
    }
  }

  function start() {
    const picker = document.getElementById('ulejra-team-picker');
    const select = document.getElementById('ulejra-team-select');
    const status = document.getElementById('ulejra-team-status');
    if (!picker || !select || !status) return;
    select.addEventListener('change', () => choose(select, status));
    const refresh = () => load(picker, select, status);
    const ready = window.ulejraAuthGate?.done ?? Promise.resolve();
    ready.then(refresh);
    // A team agent added or revoked on the web shows up when the app comes back to the front.
    window.addEventListener('focus', refresh);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
