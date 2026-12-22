// Multas - Carros de Terceiros: alerta "e-mail não enviado, mas ainda no
// prazo" (pedido do Sérgio, 2026-12-22). Mostra, ao lado do botão ENVIAR
// MULTAS POR E-MAIL, quantas infrações já têm data limite de indicação
// cadastrada, ainda não venceram (data_limite_defesa >= hoje) e não têm
// nenhuma data gravada na coluna "Data Email" - ou seja, o e-mail ainda não
// foi enviado para elas. Infração com prazo já vencido NÃO entra aqui (isso
// já é tratado à parte); esse alerta é só para o que ainda dá tempo de
// enviar. Clique abre a lista por veículo, com botão para preparar o e-mail
// na hora ou filtrar a tabela pela placa. Só leitura: não grava nada.
// Depende de multas-terceiros.js (multasCache, renderizarLista,
// filtrarPorPlaca), multas-terceiros-email.js (garantirModal, mostrarModal,
// esconderModal, meEsc, meFmtValor, meFmtData, meDataLocalIso, prepararEmail).

// Infração ainda dentro do prazo (data_limite_defesa cadastrada e >= hoje) e
// sem nenhum e-mail registrado (data_email vazio).
function multaSemEmailNoPrazo(m, hoje){
    if(!m || m.data_email) return false;
    const limite = m.data_limite_defesa;
    if(!limite) return false;
    return String(limite).slice(0, 10) >= (hoje || meDataLocalIso());
}

// Agrupa por veículo: [{placa, veiculo, multas, total, limite}] (prazo mais
// próximo de vencer primeiro - mais urgente primeiro).
function veiculosSemEmailNoPrazo(multas, hoje){
    hoje = hoje || meDataLocalIso();
    const grupos = new Map();
    (multas || []).filter(m => multaSemEmailNoPrazo(m, hoje)).forEach(m => {
        const placa = m.veiculos_terceiros?.placa || '(sem placa)';
        if(!grupos.has(placa)) grupos.set(placa, {placa, veiculo: m.veiculos_terceiros?.proprietario_nome || '', multas: [], total: 0, limite: null});
        const g = grupos.get(placa);
        g.multas.push(m);
        g.total = Math.round((g.total + (Number(m.valor) || 0)) * 100) / 100;
        const l = String(m.data_limite_defesa).slice(0, 10);
        if(!g.limite || l < g.limite) g.limite = l;
    });
    return [...grupos.values()].sort((a, b) =>
        String(a.limite || '9999').localeCompare(String(b.limite || '9999')) || a.placa.localeCompare(b.placa));
}

// ---------------------------------------------------------------- botão de alerta
function atualizarAlertaEmailPendente(){
    const b = document.getElementById('btnAlertaEmailPendente');
    if(!b) return;
    const hoje = meDataLocalIso();
    const grupos = veiculosSemEmailNoPrazo(multasCache, hoje);
    const qtdMultas = grupos.reduce((s, g) => s + g.multas.length, 0);
    if(grupos.length === 0){
        b.className = 'btn btn-outline-success';
        b.innerHTML = '<i class="bi bi-check-circle"></i> Nenhum e-mail pendente';
        b.title = 'Todas as infrações dentro do prazo já têm e-mail enviado (Data Email preenchida).';
        return;
    }
    b.className = 'btn btn-warning text-dark alerta-email-pendente-pulsar';
    b.innerHTML = `<i class="bi bi-envelope-exclamation-fill"></i> ${qtdMultas} multa${qtdMultas > 1 ? 's' : ''} sem e-mail (no prazo)`;
    b.title = `${qtdMultas} infração${qtdMultas > 1 ? 'ões' : ''} em ${grupos.length} veículo${grupos.length > 1 ? 's' : ''}, ainda dentro do prazo de indicação, sem e-mail enviado (Data Email vazia). Clique para ver a lista.`;
}

function instalarAlertaEmailPendente(){
    if(document.getElementById('btnAlertaEmailPendente')) return;
    const ref = document.getElementById('btnEnviarMultasEmail');
    if(!ref) return;
    if(!document.getElementById('estiloAlertaEmailPendente')){
        const st = document.createElement('style');
        st.id = 'estiloAlertaEmailPendente';
        st.textContent = '@keyframes alertaEmailPendentePulsar{0%{box-shadow:0 0 0 0 rgba(255,193,7,.7)}70%{box-shadow:0 0 0 8px rgba(255,193,7,0)}100%{box-shadow:0 0 0 0 rgba(255,193,7,0)}}.alerta-email-pendente-pulsar{animation:alertaEmailPendentePulsar 2s infinite}';
        document.head.appendChild(st);
    }
    const b = document.createElement('button');
    b.id = 'btnAlertaEmailPendente';
    b.type = 'button';
    b.className = 'btn btn-outline-secondary';
    b.innerHTML = '<i class="bi bi-hourglass-split"></i> Verificando e-mails...';
    b.onclick = () => abrirAlertaEmailPendente();
    ref.insertAdjacentElement('afterend', b);
    atualizarAlertaEmailPendente();
}

if(typeof renderizarLista === 'function' && !renderizarLista.__alertaEmailPendente){
    const origAlertaEmail = renderizarLista;
    const novoAlertaEmail = function(){ const r = origAlertaEmail.apply(this, arguments); atualizarAlertaEmailPendente(); return r; };
    novoAlertaEmail.__alertaEmailPendente = true;
    renderizarLista = novoAlertaEmail;   // eslint-disable-line no-global-assign
}

if(typeof document !== 'undefined'){
    const iniciarAlertaEmail = () => setTimeout(instalarAlertaEmailPendente, 0);
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarAlertaEmail);
    else iniciarAlertaEmail();
}

// ---------------------------------------------------------------- janela com a lista
function abrirAlertaEmailPendente(){
    const hoje = meDataLocalIso();
    const grupos = veiculosSemEmailNoPrazo(multasCache, hoje);
    const el = garantirModal('modalAlertaEmailPendente', 'modal-xl');
    const qtdMultas = grupos.reduce((s, g) => s + g.multas.length, 0);
    const total = grupos.reduce((s, g) => s + g.total, 0);

    const linhas = grupos.map(g => {
        const multas = g.multas.slice().sort((a, b) => String(a.data_limite_defesa || '9999').localeCompare(String(b.data_limite_defesa || '9999')));
        const ids = multas.map(m => m.id);
        const detalhes = multas.map(m => {
            const dias = Math.round((new Date(String(m.data_limite_defesa).slice(0, 10)) - new Date(hoje)) / 86400000);
            const urgente = dias <= 3;
            return `<div class="d-flex flex-wrap align-items-center gap-2 small py-1 border-top">
                <span>#${m.id} – ${meEsc(m.numero_auto || '')}</span>
                <span class="text-nowrap">R$ ${meFmtValor(m.valor)}</span>
                <span class="${urgente ? 'text-danger fw-bold' : 'text-muted'}">limite ${meFmtData(m.data_limite_defesa)} (${dias <= 0 ? 'vence hoje' : dias + ' dia' + (dias > 1 ? 's' : '')})</span>
            </div>`;
        }).join('');
        const diasG = Math.round((new Date(g.limite) - new Date(hoje)) / 86400000);
        const urgenteG = diasG <= 3;
        return `<tr>
            <td class="fw-bold text-nowrap">${meEsc(g.placa)}<div class="small fw-normal text-muted">${meEsc(g.veiculo)}</div></td>
            <td class="text-center">${g.multas.length}</td>
            <td class="text-end text-nowrap">R$ ${meFmtValor(g.total)}</td>
            <td class="text-nowrap ${urgenteG ? 'text-danger fw-bold' : ''}">${meFmtData(g.limite)}</td>
            <td style="min-width:280px"><details><summary class="small">ver multas</summary>${detalhes}</details></td>
            <td class="text-nowrap">
                <button class="btn btn-sm btn-primary mb-1" onclick="prepararEmailAlerta([${ids.join(',')}])"><i class="bi bi-envelope"></i> Preparar e-mail</button>
                <button class="btn btn-sm btn-outline-primary" onclick="filtrarAlertaEmailPendente('${meEsc(g.placa)}')"><i class="bi bi-funnel"></i> Ver na tabela</button>
            </td>
        </tr>`;
    }).join('');

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header bg-warning">
            <h5 class="modal-title"><i class="bi bi-envelope-exclamation-fill"></i> E-mail não enviado - infrações ainda no prazo</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${grupos.length === 0 ? '<p class="text-success mb-0"><i class="bi bi-check-circle"></i> Nenhuma infração pendente no momento.</p>' : `
            <p class="mb-2"><b>${grupos.length}</b> veículo${grupos.length > 1 ? 's' : ''} · <b>${qtdMultas}</b> multa${qtdMultas > 1 ? 's' : ''} sem e-mail · total <b>R$ ${meFmtValor(total)}</b></p>
            <div class="table-responsive"><table class="table table-sm align-middle mb-0">
                <thead><tr><th>Veículo</th><th class="text-center">Multas</th><th class="text-end">Total</th><th>Limite mais próximo</th><th>Multas</th><th></th></tr></thead>
                <tbody>${linhas}</tbody>
            </table></div>
            <div class="small text-muted mt-2">Lista as infrações com data limite para indicação cadastrada, ainda não vencida, e sem nenhuma data gravada em "Data Email". Depois de enviar (ou registrar o envio de outra forma), a infração sai desta lista.</div>`}
        </div>
        <div class="modal-footer"><button class="btn btn-outline-secondary" data-bs-dismiss="modal">Fechar</button></div>`;
    mostrarModal(el);
}

function prepararEmailAlerta(ids){
    esconderModal(document.getElementById('modalAlertaEmailPendente'));
    prepararEmail(ids);
}

function filtrarAlertaEmailPendente(placa){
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
    esconderModal(document.getElementById('modalAlertaEmailPendente'));
    document.getElementById('lista')?.scrollIntoView?.({behavior: 'smooth', block: 'start'});
}

if(typeof module !== 'undefined' && module.exports){
    module.exports = {multaSemEmailNoPrazo, veiculosSemEmailNoPrazo};
}
