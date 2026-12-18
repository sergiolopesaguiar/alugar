// Multas: ícone "Código de Barras" ao lado do Registro Pg Detran (um código por multa).
// - Sem código: ícone cinza; clique abre a janela para colar o código e salvar.
// - Com código: clique copia o código completo para a área de transferência.
//   Cor: vermelho = pagamento pendente; verde = Registro Pg Detran contém "PAGO";
//   cinza = Registro Pg Detran contém "AGENDADO". Se o registro for apagado/mudado,
//   a cor volta a ser calculada (ex.: volta a vermelho).
// - Copiar NÃO registra pagamento. A numeração não aparece na tabela.
// - Guardado em multas.codigo_barras (texto: mantém zeros à esquerda).
// Depende de multas.js (multasCache, listaExibidaAtual, renderizarLista) e de
// multas-email.js (garantirModal, mostrarModal, esconderModal, meEsc).

// Situação do pagamento a partir do texto livre de "Registro Pg Detran".
function situacaoPagamentoDetran(texto){
    const t = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
    if(/\bNAO\s+PAGO\b/.test(t)) return 'pendente';
    if(/\bPAGO\b/.test(t)) return 'pago';
    if(/\bAGENDAD/.test(t)) return 'agendado';
    return 'pendente';
}

// Só dígitos (o código colado pode vir com espaços, pontos ou hífens).
function limparCodigoBarras(valor){
    return String(valor || '').replace(/[\s.\-]/g, '');
}

function estadoIconeCodigo(m){
    if(!m.codigo_barras) return {cor: 'btn-outline-secondary', icone: 'bi-clipboard', titulo: 'Código de Barras: nenhum código cadastrado (clique para colar o código do boleto)'};
    const s = situacaoPagamentoDetran(m.registro_pg_detran);
    if(s === 'pago') return {cor: 'btn-success', icone: 'bi-clipboard-check', titulo: 'Código de Barras: multa paga (clique para copiar o código)'};
    if(s === 'agendado') return {cor: 'btn-outline-secondary', icone: 'bi-clipboard-check', titulo: 'Código de Barras: pagamento agendado (clique para copiar o código)'};
    return {cor: 'btn-danger', icone: 'bi-clipboard', titulo: 'Código de Barras: pagamento pendente (clique para copiar o código)'};
}

// Chamado por renderizarLista (multas.js) dentro da célula "Registro Pg Detran".
function iconeCodigoBarras(m){
    const e = estadoIconeCodigo(m);
    return `<button type="button" class="btn btn-sm ${e.cor} py-0 px-1 me-1 align-baseline" style="line-height:1.2" title="${e.titulo}" onclick="clicarCodigoBarras(${m.id})"><i class="bi ${e.icone}"></i></button>`;
}

function multaDoCodigo(id){
    return (multasCache || []).find(m => m.id === id);
}

function clicarCodigoBarras(id){
    const m = multaDoCodigo(id);
    if(!m) return;
    if(m.codigo_barras){
        copiarCodigoBarras(m);
    } else {
        abrirJanelaCodigoBarras(id);
    }
}

async function copiarTexto(texto){
    try {
        await navigator.clipboard.writeText(texto);
        return true;
    } catch(e){
        // Plano B para navegadores sem permissão de clipboard.
        const ta = document.createElement('textarea');
        ta.value = texto;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch(e2){}
        ta.remove();
        return ok;
    }
}

async function copiarCodigoBarras(m){
    const ok = await copiarTexto(m.codigo_barras);
    mostrarAvisoCodigo(
        ok ? 'Código copiado com sucesso!' : 'Não foi possível copiar automaticamente. Abra "Editar código" e copie manualmente.',
        ok ? 'success' : 'danger',
        m.id);
}

// Mensagem temporária (canto inferior direito), com atalho para editar o código.
function mostrarAvisoCodigo(texto, tipo, multaId){
    let area = document.getElementById('areaAvisosCodigo');
    if(!area){
        area = document.createElement('div');
        area.id = 'areaAvisosCodigo';
        area.className = 'toast-container position-fixed bottom-0 end-0 p-3';
        area.style.zIndex = 1090;
        document.body.appendChild(area);
    }
    const el = document.createElement('div');
    el.className = `toast align-items-center text-bg-${tipo} border-0`;
    el.setAttribute('role', 'status');
    el.innerHTML = `
        <div class="d-flex align-items-center">
            <div class="toast-body"><i class="bi bi-clipboard-check"></i> ${texto}</div>
            ${multaId ? `<button type="button" class="btn btn-sm btn-light me-2" onclick="abrirJanelaCodigoBarras(${multaId})">Editar código</button>` : ''}
            <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button>
        </div>`;
    area.appendChild(el);
    el.addEventListener('hidden.bs.toast', () => el.remove());
    bootstrap.Toast.getOrCreateInstance(el, {delay: 3500}).show();
}

let codigoMultaAtual = null;

function abrirJanelaCodigoBarras(id){
    codigoMultaAtual = id;
    desenharJanelaCodigoBarras();
    mostrarModal(garantirModal('modalCodigoBarras', ''));
    setTimeout(() => document.getElementById('codigoBarrasInput')?.focus(), 300);
}

function desenharJanelaCodigoBarras(msg, tipoMsg){
    const el = garantirModal('modalCodigoBarras', '');
    const m = multaDoCodigo(codigoMultaAtual) || {};
    const tem = !!m.codigo_barras;
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-upc"></i> Código de Barras – multa #${m.id ?? ''} ${m.numero_auto ? '(' + meEsc(m.numero_auto) + ')' : ''}</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${msg ? `<div class="alert alert-${tipoMsg || 'info'} py-2">${msg}</div>` : ''}
            <div class="small text-muted mb-1">${m.veiculos_terceiros?.placa ? meEsc(m.veiculos_terceiros.placa) + ' · ' : ''}Registro Pg Detran: ${meEsc(m.registro_pg_detran || '(vazio)')}</div>
            <label class="form-label mb-0 small">Código do boleto (cole aqui)</label>
            <textarea id="codigoBarrasInput" class="form-control font-monospace" rows="2" placeholder="Cole a linha digitável / código de barras do boleto">${meEsc(m.codigo_barras || '')}</textarea>
            <div class="small text-muted mt-1">Espaços, pontos e hífens são removidos; todos os dígitos (inclusive zeros à esquerda) são mantidos.</div>
        </div>
        <div class="modal-footer">
            ${tem ? `<button type="button" class="btn btn-outline-danger me-auto" onclick="excluirCodigoBarras()"><i class="bi bi-trash"></i> Excluir código</button>
                     <button type="button" class="btn btn-outline-primary" onclick="copiarCodigoBarras(multaDoCodigo(codigoMultaAtual))"><i class="bi bi-clipboard"></i> Copiar</button>` : ''}
            <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
            <button type="button" id="btnSalvarCodigoBarras" class="btn btn-success" onclick="salvarCodigoBarras()">Salvar</button>
        </div>`;
}

async function gravarCodigoBarras(id, valor){
    const {error} = await supabaseClient.from('multas_terceiros').update({codigo_barras: valor}).eq('id', id);
    if(error) throw new Error(error.message);
    const m = multaDoCodigo(id);
    if(m) m.codigo_barras = valor;
    renderizarLista(listaExibidaAtual);
}

async function salvarCodigoBarras(){
    const codigo = limparCodigoBarras(document.getElementById('codigoBarrasInput').value);
    if(!codigo){ desenharJanelaCodigoBarras('Cole o código do boleto antes de salvar.', 'warning'); return; }
    if(!/^\d+$/.test(codigo)){
        desenharJanelaCodigoBarras('O código deve ter só números. Confira o que foi colado.', 'danger');
        document.getElementById('codigoBarrasInput').value = codigo;
        return;
    }
    if(![44, 47, 48].includes(codigo.length) &&
       !confirm(`O código tem ${codigo.length} dígitos (o normal é 44, 47 ou 48). Salvar mesmo assim?`)) return;
    const m = multaDoCodigo(codigoMultaAtual);
    if(m && m.codigo_barras && m.codigo_barras !== codigo &&
       !confirm('Substituir o código já cadastrado por este novo?')) return;
    try {
        await gravarCodigoBarras(codigoMultaAtual, codigo);
        esconderModal(document.getElementById('modalCodigoBarras'));
        mostrarAvisoCodigo('Código salvo.', 'success');
    } catch(e){
        desenharJanelaCodigoBarras('Não foi possível salvar: ' + meEsc(e.message), 'danger');
    }
}

async function excluirCodigoBarras(){
    if(!confirm('Excluir o código de barras desta multa?')) return;
    try {
        await gravarCodigoBarras(codigoMultaAtual, null);
        esconderModal(document.getElementById('modalCodigoBarras'));
        mostrarAvisoCodigo('Código excluído.', 'secondary');
    } catch(e){
        desenharJanelaCodigoBarras('Não foi possível excluir: ' + meEsc(e.message), 'danger');
    }
}
