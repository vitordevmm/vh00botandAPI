import { env } from "#env";

type DiscordUser = { id: string; username: string; global_name?: string | null; avatar?: string | null };
export type VerificationOutcome = "verified" | "review" | "banned" | "pending" | "error";

function escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

const brandUrl = new URL("/brand/vh00-logo.png", env.PANEL_APP_URL).toString();
const faviconUrl = new URL("/favicon.png", env.PANEL_APP_URL).toString();
export const termsVersion = "2026-12-15";

const styles = `
:root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#090a09;color:#f0f2ee;font-synthesis:none}
*{box-sizing:border-box}body{margin:0;min-height:100svh;background:#090a09}button,a{font:inherit}a{color:inherit}button{cursor:pointer}
.shell{min-height:100svh;display:flex;flex-direction:column}.topbar{height:68px;border-bottom:1px solid #252925;display:flex;align-items:center;justify-content:space-between;padding:0 clamp(20px,5vw,72px)}
.brand{display:inline-flex;align-items:center;gap:12px;text-decoration:none}.brand img{width:56px;height:40px;object-fit:contain}.brand span{font-size:14px;font-weight:600;letter-spacing:-.02em}.top-note{font-size:12px;color:#858d83}
.main{width:min(100%,1080px);margin:auto;padding:72px 28px 88px}.eyebrow{margin:0 0 12px;color:#8cbe86;font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:600}.intro{font-size:clamp(32px,4vw,52px);font-weight:600;letter-spacing:-.045em;line-height:1.08;margin:0 0 20px}.lead{max-width:580px;margin:0;color:#a8afa5;font-size:16px;line-height:1.7}
.landing-grid{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(320px,.8fr);gap:clamp(28px,6vw,96px);align-items:center}.action{display:inline-flex;align-items:center;justify-content:center;gap:12px;min-height:48px;margin-top:36px;padding:0 22px;border:1px solid #90ce80;border-radius:8px;background:#90ce80;color:#0b1109;text-decoration:none;font-size:14px;font-weight:600;transition:background .18s ease,transform .18s ease}.action:hover{background:#a3dc94;transform:translateY(-1px)}.action:focus-visible,.secondary:focus-visible{outline:2px solid #d7f5cf;outline-offset:3px}.action svg{width:16px;height:16px}
.card{border:1px solid #282d28;border-radius:16px;background:#111411;padding:28px}.card-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:20px;border-bottom:1px solid #262b26;color:#e7ece5;font-size:13px;font-weight:600}.secure-dot{display:inline-flex;align-items:center;gap:8px;color:#899388;font-size:11px;font-weight:500}.secure-dot:before{content:"";width:6px;height:6px;border-radius:50%;background:#8ecf7e}.card h2{font-size:17px;letter-spacing:-.02em;font-weight:600;margin:28px 0 12px}.card p{font-size:13px;line-height:1.7;color:#9ca59b;margin:0}.rule{height:1px;background:#282d28;margin:24px 0}.foot{margin-top:auto;padding:20px clamp(20px,5vw,72px);border-top:1px solid #252925;color:#777e76;font-size:11px}
.result-main{width:min(100%,560px);margin:auto;padding:64px 24px 88px}.result-card{border:1px solid #282d28;border-radius:18px;background:#111411;padding:40px;text-align:center}.avatar-wrap{--ring:#5b9de7;width:132px;height:132px;margin:0 auto 32px;display:grid;place-items:center;position:relative}.avatar-wrap:before{content:"";position:absolute;inset:0;border-radius:50%;border:3px solid #2a3031;border-top-color:var(--ring);border-right-color:var(--ring);animation:spin 1.6s linear infinite}.avatar-wrap:after{content:"";position:absolute;inset:8px;border-radius:50%;border:1px solid #303630}.avatar{width:108px;height:108px;border-radius:50%;object-fit:cover;background:#202521}.avatar-fallback{display:grid;place-items:center;font-size:40px;font-weight:600;color:#b5d5ae}.state-verified .avatar-wrap{--ring:#8fcf7d}.state-review .avatar-wrap,.state-banned .avatar-wrap,.state-pending .avatar-wrap,.state-error .avatar-wrap{--ring:#e17878}.state-verified .avatar-wrap:before,.state-review .avatar-wrap:before,.state-banned .avatar-wrap:before,.state-pending .avatar-wrap:before,.state-error .avatar-wrap:before{animation:none;border-color:var(--ring)}
.user-name{font-size:13px;color:#8f9a90;margin:0 0 16px}.result-card h1{font-size:28px;letter-spacing:-.035em;font-weight:600;margin:0 0 12px}.result-body{color:#a6aea4;line-height:1.65;font-size:14px;margin:0 auto;max-width:390px}.progress-line{display:flex;align-items:center;justify-content:space-between;color:#8f9a90;font-size:12px;margin:28px 0 10px}.percent{color:#d8e5d5;font-variant-numeric:tabular-nums}.track{height:4px;background:#282e2c;border-radius:8px;overflow:hidden}.fill{height:100%;width:0;background:#5b9de7;border-radius:8px;transition:width .5s ease,background .3s ease}.state-verified .fill{background:#8fcf7d}.state-review .fill,.state-banned .fill,.state-pending .fill,.state-error .fill{background:#e17878}
.result-actions{display:flex;justify-content:center;gap:10px;margin-top:30px;flex-wrap:wrap}.result-actions:empty{display:none}.result-actions .action{margin:0}.secondary{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 20px;border:1px solid #353c35;border-radius:8px;background:#171b17;color:#e7ece5;text-decoration:none;font-size:14px;font-weight:500}.secondary:hover{background:#202620}.privacy{font-size:11px;line-height:1.6;color:#788176;margin:24px 0 0}
.consent{display:flex;align-items:flex-start;gap:12px;max-width:580px;margin-top:28px;color:#c7d0c5;font-size:13px;line-height:1.6}.consent input{width:18px;height:18px;margin:2px 0 0;accent-color:#90ce80;flex:none}.consent a,.policy-links a,.policy-main a{color:#a9d99d;text-underline-offset:3px}.consent-form .action{margin-top:20px}.policy-links{display:flex;gap:16px;flex-wrap:wrap;margin-top:26px;font-size:12px}.policy-main{width:min(100%,760px);margin:auto;padding:55px 24px 90px}.policy-main h1{font-size:clamp(30px,4vw,44px);letter-spacing:-.04em}.policy-main h2{font-size:18px;margin:34px 0 10px}.policy-main p,.policy-main li{color:#b3bcb1;line-height:1.7;font-size:14px}.policy-main ul{padding-left:22px}
@keyframes spin{to{transform:rotate(360deg)}}@media(max-width:740px){.topbar{height:60px}.top-note{display:none}.main{padding:52px 22px 72px}.landing-grid{grid-template-columns:1fr;gap:42px}.lead{font-size:15px}.card{padding:24px}.result-main{padding:40px 16px 64px}.result-card{padding:32px 22px}.result-card h1{font-size:25px}.result-actions>*{width:100%}}@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
`;

function layout(title: string, content: string, script = "") {
    return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="theme-color" content="#090a09"><link rel="icon" href="${escapeHtml(faviconUrl)}"><title>${escapeHtml(title)} · vh00</title><style>${styles}</style></head><body><div class="shell"><header class="topbar"><a class="brand" href="/verify" aria-label="vh00, início da verificação"><img src="${escapeHtml(brandUrl)}" alt=""><span>vh00</span></a><span class="top-note">Verificação do servidor</span></header>${content}<footer class="foot">vh00 · Verificação de membros do servidor Discord</footer></div>${script}</body></html>`;
}

export function verificationLanding() {
    const content = `<main class="main"><div class="landing-grid"><section><p class="eyebrow">Acesso ao servidor</p><h1 class="intro">Verifique sua conta Discord</h1><p class="lead">Entre com a conta que você usa no servidor vh00. Vamos confirmar sua identidade e conferir se ela pode receber o cargo de acesso.</p><form class="consent-form" method="post" action="/verify/accept"><label class="consent"><input type="checkbox" name="accept" value="yes" required><span>Li e aceito os <a href="/terms" target="_blank" rel="noopener">Termos de uso</a>, a <a href="/privacy" target="_blank" rel="noopener">Política de dados</a> e a <a href="/refunds" target="_blank" rel="noopener">Política de reembolso</a>.</span></label><button class="action" type="submit">Aceitar e continuar com Discord</button></form></section><aside class="card"><div class="card-head"><span>Antes de continuar</span><span class="secure-dot">Conta Discord</span></div><h2>Uma verificação para este servidor</h2><p>Você autoriza o Discord a informar sua identidade. O vh00 registra um identificador protegido do seu IP para detectar contas relacionadas. Se outras pessoas usam a mesma conexão, sua conta pode precisar de revisão manual.</p><div class="rule"></div><p>O acesso ao painel de administração permanece restrito ao proprietário do servidor.</p><nav class="policy-links" aria-label="Políticas"><a href="/terms">Termos de uso</a><a href="/privacy">Política de dados</a><a href="/refunds">Reembolsos</a></nav></aside></div></main>`;
    return layout("Verificar conta", content);
}

export function verificationPolicy(kind: "terms" | "privacy" | "refunds") {
    const pages = {
        terms: { title: "Termos de uso", body: `<p>Atualizados em 15/12/2026. Estes termos se aplicam ao acesso ao servidor Discord vh00 e à verificação de membros.</p><h2>Conta e acesso</h2><p>Use sua própria conta Discord e forneça informações verdadeiras. O acesso pode ser recusado ou submetido a revisão quando houver indícios de abuso, fraude ou violação das regras do servidor. Pessoas que compartilham conexão podem solicitar revisão individual.</p><h2>Vendas e contatos de terceiros</h2><p>Negociações iniciadas por outros membros, mensagens privadas, links externos e ofertas de terceiros não são vendas oficiais do vh00. Antes de pagar, confirme nos canais oficiais do servidor quem é o vendedor e quais são as condições. O vh00 não controla transações independentes entre membros. Isso não afasta responsabilidades que a lei atribua ao próprio vh00 por produtos ou serviços que ele oferecer.</p><h2>Alterações e contato</h2><p>O aplicativo .exe é opcional. Se decidir usá-lo, siga as instruções oficiais de instalação e uso; isso reduz riscos, mas não permite garantir ausência total de falhas, incompatibilidades ou efeitos no dispositivo. As regras podem ser atualizadas com aviso nesta página. Para dúvidas ou contestação, contate a administração pelos canais oficiais do servidor vh00.</p>` },
        privacy: { title: "Política de dados", body: `<p>Atualizada em 15/12/2026. O projeto vh00 trata dados para identificar membros, conceder acesso, proteger o servidor e apurar abuso.</p><h2>Dados utilizados</h2><p>Ao entrar com Discord, recebemos seu ID, nome e avatar públicos. Registramos horários, estado da verificação, cargos e decisões de moderação. O endereço IP é transformado no servidor em um identificador HMAC antes de ser guardado; ele pode indicar conexão compartilhada e não prova que duas contas pertencem à mesma pessoa. Se você usar o aplicativo .exe, ele enviará o identificador do dispositivo à API para vincular uma key a um dispositivo; somente um hash HMAC do HWID será guardado no Firestore.</p><h2>Uso e armazenamento</h2><p>Os registros ficam no Firestore e são acessados pela equipe autorizada por meio da API. Discord, provedores de hospedagem e infraestrutura participam do fluxo conforme seus serviços. Cookies de sessão são usados para concluir o login e impedir acesso administrativo não autorizado. Não vendemos dados pessoais.</p><h2>Seus direitos</h2><p>Você pode pedir acesso, correção ou revisão de seus dados e decisões, além de outros direitos previstos na LGPD. Solicite à administração pelos canais oficiais do servidor. Alguns registros podem ser mantidos quando necessários para segurança ou obrigação legal. Prazo específico de retenção será publicado antes de ampliar o sistema.</p>` },
        refunds: { title: "Política de reembolso", body: `<p>Atualizada em 15/12/2026. A verificação do servidor não é uma compra. Esta política vale para vendas oficiais do vh00 quando forem disponibilizadas.</p><h2>Compras oficiais</h2><p>Condições de preço, entrega, suporte e vendedor devem aparecer antes do pagamento. Se uma compra oficial não for entregue, apresentar defeito ou houver cobrança incorreta, contate a administração com os dados da transação para análise e correção.</p><h2>Direito de arrependimento</h2><p>Compras realizadas fora de estabelecimento comercial podem estar sujeitas ao direito de arrependimento de 7 dias previsto no Código de Defesa do Consumidor. Não oferecemos reembolsos voluntários fora das hipóteses previstas em lei. Pedidos baseados no direito de arrependimento, defeito, não entrega ou cobrança incorreta serão analisados conforme a lei aplicável; esta política não reduz direitos legais de reembolso ou garantia.</p><h2>Negócios de terceiros</h2><p>Para compras feitas diretamente com outros membros ou vendedores externos, procure o vendedor e o meio de pagamento utilizado. O vh00 não processa essas transações independentes, sem prejuízo das responsabilidades que a lei possa atribuir em cada caso.</p>` },
    };
    const selected = pages[kind];
    return layout(selected.title, `<main class="policy-main"><p class="eyebrow">vh00 · Políticas</p><h1>${selected.title}</h1>${selected.body}<p><a href="/verify">Voltar à verificação</a></p></main>`);
}

export function verificationProgress(user: DiscordUser, nonce: string, discordUrl: string) {
    const displayName = escapeHtml(user.global_name || user.username || "Membro");
    const validAvatar = /^\d{17,20}$/.test(user.id) && user.avatar && /^[a-zA-Z0-9_]+$/.test(user.avatar)
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=256`
        : null;
    const avatar = validAvatar ? `<img class="avatar" src="${escapeHtml(validAvatar)}" alt="Avatar de ${displayName}">` : `<span class="avatar avatar-fallback" aria-hidden="true">${escapeHtml((user.global_name || user.username || "V").slice(0, 1).toUpperCase())}</span>`;
    const content = `<main class="result-main"><section class="result-card state-checking" id="verification" data-nonce="${escapeHtml(nonce)}" data-discord-url="${escapeHtml(discordUrl)}" aria-live="polite"><div class="avatar-wrap">${avatar}</div><p class="user-name">${displayName}</p><h1 id="state-title">Verificando sua conta</h1><p class="result-body" id="state-body">Confirmando sua identidade com o Discord</p><div class="progress-line"><span id="step-label">Preparando verificação</span><span class="percent" id="percent">0%</span></div><div class="track" id="progress-track" role="progressbar" aria-label="Progresso da verificação" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="fill" id="fill"></div></div><div class="result-actions" id="actions"></div><p class="privacy">Você pode fechar esta página e iniciar novamente se a conexão for interrompida.</p></section></main>`;
    const script = `<script>
(() => {
  const card = document.getElementById('verification');
  const title = document.getElementById('state-title');
  const body = document.getElementById('state-body');
  const label = document.getElementById('step-label');
  const percent = document.getElementById('percent');
  const track = document.getElementById('progress-track');
  const fill = document.getElementById('fill');
  const actions = document.getElementById('actions');
  let value = 0;
  let finished = false;
  function setProgress(next) {
    value = next;
    fill.style.width = next + '%';
    percent.textContent = next + '%';
    track.setAttribute('aria-valuenow', String(next));
  }
  const stages = ['Confirmando identidade', 'Consultando o servidor', 'Concluindo verificação'];
  const timer = setInterval(() => {
    if (finished) return;
    setProgress(Math.min(90, value + (value < 55 ? 5 : 2)));
    label.textContent = stages[value < 34 ? 0 : value < 68 ? 1 : 2];
  }, 330);
  function addAction(text, href, secondary) {
    const link = document.createElement('a');
    link.className = secondary ? 'secondary' : 'action';
    link.href = href;
    link.textContent = text;
    actions.append(link);
  }
  function finish(data) {
    finished = true;
    clearInterval(timer);
    const state = ['verified','review','banned','pending'].includes(data.status) ? data.status : 'error';
    card.className = 'result-card state-' + state;
    title.textContent = data.title || 'Não foi possível concluir';
    body.textContent = data.body || 'Tente novamente em instantes.';
    label.textContent = state === 'verified' ? 'Verificação concluída' : 'Verificação não concluída';
    setProgress(100);
    track.setAttribute('aria-label', state === 'verified' ? 'Verificação concluída' : 'Verificação encerrada');
    if (state === 'verified') addAction('Continuar para o Discord', card.dataset.discordUrl, false);
    else if (state === 'review' || state === 'banned') addAction('Voltar ao Discord', card.dataset.discordUrl, true);
    else addAction('Tentar novamente', '/verify', false);
  }
  fetch('/auth/verify/complete', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce: card.dataset.nonce })
  }).then(async response => {
    const data = await response.json();
    if (!response.ok && !data.status) data.status = 'error';
    finish(data);
  }).catch(() => finish({ status: 'error', title: 'Falha de conexão', body: 'Não conseguimos concluir a verificação. Confira sua conexão e tente novamente.' }));
})();
</script>`;
    return layout("Verificando conta", content, script);
}

export function verificationOutcome(title: string, body: string, status: VerificationOutcome = "error") {
    const className = status === "verified" ? "verified" : status;
    const action = status === "verified"
        ? `<a class="action" href="https://discord.com/channels/${escapeHtml(env.GUILD_ID)}">Continuar para o Discord</a>`
        : status === "review" || status === "banned"
            ? `<a class="secondary" href="https://discord.com/channels/${escapeHtml(env.GUILD_ID)}">Voltar ao Discord</a>`
            : `<a class="action" href="/verify">Tentar novamente</a>`;
    const content = `<main class="result-main"><section class="result-card state-${className}"><div class="avatar-wrap"><span class="avatar avatar-fallback" aria-hidden="true">v</span></div><h1>${escapeHtml(title)}</h1><p class="result-body">${escapeHtml(body)}</p><div class="result-actions">${action}</div></section></main>`;
    return layout(title, content);
}
