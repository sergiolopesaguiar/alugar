// Multas: alerta "boletos a pagar" (pedido do Sérgio, 2026-12-14).
// Mostra, ao lado do botão Consultar DETRAN, quantos veículos têm multa com o
// ícone "Registro Pg Detran" em VERMELHO - ou seja, com código de barras
// gravado e Registro Pg Detran que não é PAGO nem AGENDADO (mesma regra do
// ícone, em multas-codigo-barras.js). Clique abre a lista por veículo, com o
// valor somado, o vencimento mais próximo, botão para copiar cada código e
// botão para filtrar a tabela pela placa. Só leitura: não grava nada.
// Depende de multas.js (multasCache, renderizarLista, filtrarPorPlaca),
// multas-email.js (garantirModal, mostrarModal, esconderModal, meEsc,
// meFmtValor, meFmtData) e multas-codigo-barras.js (situacaoPagamentoDetran,
// clicarCodigoBarras).

// Multa com ícone vermelho = tem código e o pagamento está pendente.
function multaComBoletoPendente(m){
    if(!m || !String(m.codigo_barras || '').trim()) return false;
    const s = typeof situacaoPagamentoDetran === 'function'
        ? situacaoPagamentoDetran(m.registro_pg_detran)
        : (/\bPAGO\b|AGENDAD/i.test(String(m.registro_pg_detran || '')) && !/N[AÃ]O\s+PAGO/i.test(String(m.registro_pg_detran || '')) ? 'pago' : 'pendente');
    return s === 'pendente';
}

// Agrupa por veículo: [{placa, veiculo, multas, total, vencimento}] (mais urgente primeiro).
function veiculosComBoletoPendente(multas){
    const grupos = new Map();
    (multas || []).filter(multaComBoletoPendente).forEach(m => {
        const placa = m.veiculos?.placa || '(sem placa)';
        if(!grupos.has(placa)) grupos.set(placa, {placa, veiculo: [m.veiculos?.fabricante, m.veiculos?.modelo].filter(Boolean).join(' '), multas: [], total: 0, vencimento: null});
        const g = grupos.get(placa);
        g.multas.push(m);
        g.total = Math.round((g.total + (Number(m.valor) || 0)) * 100) / 100;
        const v = m.vencimento || null;
        if(v && (!g.vencimento || v < g.vencimento)) g.vencimento = v;
    });
    return [...grupos.values()].sort((a, b) =>
        String(a.vencimento || '9999').localeCompare(String(b.vencimento || '9999')) || a.placa.localeCompare(b.placa));
}

// ---------------------------------------------------------------- botão de alerta
function atualizarAlertaPagamento(){
    const b = document.getElementById('btnAlertaPagamento');
    if(!b) return;
    const grupos = veiculosComBoletoPendente(multasCache);
    const qtdMultas = grupos.reduce((s, g) => s + g.multas.length, 0);
    if(grupos.length === 0){
        b.className = 'btn btn-outline-success';
        b.innerHTML = '<i class="bi bi-check-circle"></i> Nenhum boleto pendente';
        b.title = 'Nenhuma multa com o ícone Registro Pg Detran em vermelho';
        return;
    }
    const total = grupos.reduce((s, g) => s + g.total, 0);
    b.className = 'btn btn-danger alerta-pagamento-pulsar';
    b.innerHTML = `<i class="bi bi-exclamation-triangle-fill"></i> ${grupos.length} veículo${grupos.length > 1 ? 's' : ''} com boleto a pagar`;
    b.title = `${qtdMultas} multa${qtdMultas > 1 ? 's' : ''} com Registro Pg Detran em vermelho (código de barras gravado e não PAGO/AGENDADO) - R$ ${meFmtValor(total)}. Clique para ver a lista.`;
}

function instalarAlertaPagamento(){
    if(document.getElementById('btnAlertaPagamento')) return;
    const ref = document.getElementById('btnConsultarDetran') || document.getElementById('btnReq_dnit');
    if(!ref) return;
    if(!document.getElementById('estiloAlertaPagamento')){
        const st = document.createElement('style');
        st.id = 'estiloAlertaPagamento';
        st.textContent = '@keyframes alertaPgPulsar{0%{box-shadow:0 0 0 0 rgba(220,53,69,.6)}70%{box-shadow:0 0 0 8px rgba(220,53,69,0)}100%{box-shadow:0 0 0 0 rgba(220,53,69,0)}}.alerta-pagamento-pulsar{animation:alertaPgPulsar 2s infinite}';
        document.head.appendChild(st);
    }
    const b = document.createElement('button');
    b.id = 'btnAlertaPagamento';
    b.type = 'button';
    b.className = 'btn btn-outline-secondary';
    b.innerHTML = '<i class="bi bi-hourglass-split"></i> Boletos...';
    b.onclick = () => abrirAlertaPagamento();
    ref.insertAdjacentElement('afterend', b);
    atualizarAlertaPagamento();
}

if(typeof renderizarLista === 'function' && !renderizarLista.__alertaPg){
    const orig = renderizarLista;
    const novo = function(){ const r = orig.apply(this, arguments); atualizarAlertaPagamento(); return r; };
    novo.__alertaPg = true;
    renderizarLista = novo;   // eslint-disable-line no-global-assign
}

if(typeof document !== 'undefined'){
    // Depois do botão Consultar DETRAN (criado por multas-detran.js no mesmo evento).
    const iniciar = () => setTimeout(instalarAlertaPagamento, 0);
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
    else iniciar();
}

// ---------------------------------------------------------------- janela com a lista
function abrirAlertaPagamento(){
    const grupos = veiculosComBoletoPendente(multasCache);
    const el = garantirModal('modalAlertaPagamento', 'modal-xl');
    const hoje = (typeof meDataLocalIso === 'function') ? meDataLocalIso() : new Date().toISOString().slice(0, 10);
    const qtdMultas = grupos.reduce((s, g) => s + g.multas.length, 0);
    const total = grupos.reduce((s, g) => s + g.total, 0);

    const linhas = grupos.map(g => {
        const multas = g.multas.slice().sort((a, b) => String(a.vencimento || '9999').localeCompare(String(b.vencimento || '9999')));
        const detalhes = multas.map(m => {
            const vencido = m.vencimento && m.vencimento < hoje;
            return `<div class="d-flex flex-wrap align-items-center gap-2 small py-1 border-top">
                <button class="btn btn-sm btn-danger py-0 px-1" title="Copiar o código de barras" onclick="clicarCodigoBarras(${m.id})"><i class="bi bi-clipboard"></i></button>
                <span>#${m.id} – ${meEsc(m.numero_auto || '')}</span>
                <span class="text-nowrap">R$ ${meFmtValor(m.valor)}</span>
                <span class="${vencido ? 'text-danger fw-bold' : 'text-muted'}">${m.vencimento ? 'venc. ' + meFmtData(m.vencimento) + (vencido ? ' (vencido)' : '') : 'sem vencimento'}</span>
                <span class="text-muted">${meEsc(m.registro_pg_detran || '(sem registro)')}</span>
            </div>`;
        }).join('');
        const vencido = g.vencimento && g.vencimento < hoje;
        return `<tr>
            <td class="fw-bold text-nowrap">${meEsc(g.placa)}<div class="small fw-normal text-muted">${meEsc(g.veiculo)}</div></td>
            <td class="text-center">${g.multas.length}</td>
            <td class="text-end text-nowrap">R$ ${meFmtValor(g.total)}</td>
            <td class="text-nowrap ${vencido ? 'text-danger fw-bold' : ''}">${g.vencimento ? meFmtData(g.vencimento) : '–'}</td>
            <td style="min-width:320px"><details><summary class="small">ver multas</summary>${detalhes}</details></td>
            <td><button class="btn btn-sm btn-outline-primary text-nowrap" onclick="filtrarAlertaPagamento('${meEsc(g.placa)}')"><i class="bi bi-funnel"></i> Ver na tabela</button></td>
        </tr>`;
    }).join('');

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header bg-danger text-white">
            <h5 class="modal-title"><i class="bi bi-exclamation-triangle-fill"></i> Boletos a pagar – Registro Pg Detran em vermelho</h5>
            <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${grupos.length === 0 ? '<p class="text-success mb-0"><i class="bi bi-check-circle"></i> Nenhuma multa com o ícone vermelho no momento.</p>' : `
            <p class="mb-2"><b>${grupos.length}</b> veículo${grupos.length > 1 ? 's' : ''} · <b>${qtdMultas}</b> multa${qtdMultas > 1 ? 's' : ''} · total <b>R$ ${meFmtValor(total)}</b>
                <span class="small text-muted">(valor cadastrado da multa; o boleto pode ter desconto ou juros)</span></p>
            <div class="table-responsive"><table class="table table-sm align-middle mb-0">
                <thead><tr><th>Veículo</th><th class="text-center">Multas</th><th class="text-end">Total</th><th>Vencimento mais próximo</th><th>Multas</th><th></th></tr></thead>
                <tbody>${linhas}</tbody>
            </table></div>
            <div class="small text-muted mt-2">Vermelho = código de barras gravado e Registro Pg Detran sem PAGO/AGENDADO. Ao pagar ou agendar, atualize o Registro Pg Detran da multa e ela sai desta lista. Copiar o código não registra pagamento.</div>`}
        </div>
        <div class="modal-footer"><button class="btn btn-outline-secondary" data-bs-dismiss="modal">Fechar</button></div>`;
    mostrarModal(el);
}

function filtrarAlertaPagamento(placa){
    const sel = document.getElementById('filtroPlaca');
    if(sel){
        if(![...sel.options].some(o => o.value === placa)){
            const o = document.createElement('option');
            o.value = placa; o.textContent = placa;
            sel.appendChild(o);
        }
        sel.value = placa;
        filtrarPorPlaca();
    }
    esconderModal(document.getElementById('modalAlertaPagamento'));
    document.getElementById('lista')?.scrollIntoView?.({behavior: 'smooth', block: 'start'});
}

if(typeof module !== 'undefined' && module.exports){
    module.exports = {multaComBoletoPendente, veiculosComBoletoPendente};
}
