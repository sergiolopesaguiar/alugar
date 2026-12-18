// Multas: requerimentos por veículo (ícones ao lado do Renavam).
// Dois documentos por veículo: "Requerimento Infração" e "Requerimento Infração DNIT".
// Um PDF de cada tipo por veículo, guardado no Google Drive de alugarveiculos@gmail.com
// (mesmo login Google e mesmas funções de Drive de multas-email.js); a tabela
// veiculos_terceiros_requerimentos guarda só os metadados.
// Depende de: multas.js (veiculosCache, filtro por placa) e multas-email.js
// (obterTokenGoogle, driveEnviarPdf, driveBaixar, driveLixeira, lerArquivoPdf,
// garantirModal, mostrarModal, meEsc, fmtTamanho).

const TIPOS_REQUERIMENTO = {
    infracao: 'Requerimento Infração',
    dnit: 'Requerimento Infração DNIT'
};

let requerimentosPorVeiculo = new Map();   // veiculo_id -> {infracao: reg, dnit: reg}
let requerimentosDisponiveis = true;
let requerimentoAtual = null;              // {veiculoId, tipo}

async function carregarRequerimentos(){
    const {data, error} = await supabaseClient
        .from('veiculos_terceiros_requerimentos')
        .select('id, veiculo_id, tipo, nome_arquivo, tamanho, drive_file_id, criado_em, atualizado_em');
    requerimentosDisponiveis = !error;
    requerimentosPorVeiculo = new Map();
    (data || []).forEach(r => {
        if(!requerimentosPorVeiculo.has(r.veiculo_id)) requerimentosPorVeiculo.set(r.veiculo_id, {});
        requerimentosPorVeiculo.get(r.veiculo_id)[r.tipo] = r;
    });
    atualizarBotoesRequerimento();
}

function veiculoFiltrado(){
    const placa = document.getElementById('filtroPlaca')?.value;
    if(!placa) return null;
    return (veiculosCache || []).find(v => v.placa === placa) || null;
}

function requerimentoDe(veiculoId, tipo){
    return (requerimentosPorVeiculo.get(veiculoId) || {})[tipo] || null;
}

// Cinza = sem documento; verde = com documento; desabilitado sem placa filtrada.
function atualizarBotoesRequerimento(){
    const v = veiculoFiltrado();
    for(const tipo of Object.keys(TIPOS_REQUERIMENTO)){
        const btn = document.getElementById('btnReq_' + tipo);
        if(!btn) continue;
        const reg = v ? requerimentoDe(v.id, tipo) : null;
        btn.disabled = !v;
        btn.classList.toggle('btn-success', !!reg);
        btn.classList.toggle('btn-outline-secondary', !reg);
        btn.title = !v
            ? `${TIPOS_REQUERIMENTO[tipo]}: filtre uma placa primeiro`
            : (reg ? `${TIPOS_REQUERIMENTO[tipo]} de ${v.placa}: ${reg.nome_arquivo} (clique para ver, baixar ou trocar)`
                   : `Anexar ${TIPOS_REQUERIMENTO[tipo]} de ${v.placa} (PDF)`);
    }
}

function abrirRequerimento(tipo){
    if(!requerimentosDisponiveis){
        alert('A tabela de requerimentos de terceiros ainda não existe no banco (rode o script sql/2026-12-multas-terceiros.sql no Supabase).');
        return;
    }
    const v = veiculoFiltrado();
    if(!v){ alert('Filtre uma placa primeiro.'); return; }
    requerimentoAtual = {veiculoId: v.id, tipo};
    desenharModalRequerimento();
    mostrarModal(garantirModal('modalRequerimento', 'modal-lg'));
}

function desenharModalRequerimento(msg, tipoMsg){
    const el = garantirModal('modalRequerimento', 'modal-lg');
    const {veiculoId, tipo} = requerimentoAtual;
    const v = (veiculosCache || []).find(x => x.id === veiculoId) || {};
    const reg = requerimentoDe(veiculoId, tipo);
    const atual = reg ? `
        <table class="table table-sm align-middle mb-3">
            <thead><tr><th>Arquivo</th><th>Tamanho</th><th>Data</th><th>Ações</th></tr></thead>
            <tbody><tr>
                <td class="text-break">${meEsc(reg.nome_arquivo)}</td>
                <td class="text-nowrap">${fmtTamanho(reg.tamanho)}</td>
                <td class="text-nowrap">${new Date(reg.atualizado_em || reg.criado_em).toLocaleDateString('pt-BR')}</td>
                <td class="text-nowrap">
                    <button class="btn btn-sm btn-outline-primary" title="Visualizar" onclick="visualizarRequerimento()"><i class="bi bi-eye"></i></button>
                    <button class="btn btn-sm btn-outline-secondary" title="Baixar" onclick="baixarRequerimento()"><i class="bi bi-download"></i></button>
                    <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluirRequerimento()"><i class="bi bi-trash"></i></button>
                </td>
            </tr></tbody>
        </table>` : '<p class="text-muted">Nenhum documento anexado para este veículo.</p>';

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-file-earmark-text"></i> ${meEsc(TIPOS_REQUERIMENTO[tipo])} – ${meEsc(v.placa || '')}</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${msg ? `<div class="alert alert-${tipoMsg || 'info'} py-2">${msg}</div>` : ''}
            ${atual}
            <div class="border rounded p-2 bg-light">
                <div class="row g-2 align-items-end">
                    <div class="col-12 col-md-8">
                        <label class="form-label mb-0 small">${reg ? 'Substituir por outro PDF' : 'Arquivo PDF'}</label>
                        <input id="requerimentoArquivo" type="file" class="form-control form-control-sm" accept="application/pdf,.pdf">
                    </div>
                    <div class="col-12 col-md-4">
                        <button id="btnEnviarRequerimento" class="btn btn-sm btn-primary w-100" onclick="enviarRequerimento()"><i class="bi bi-upload"></i> ${reg ? 'Substituir' : 'Anexar'}</button>
                    </div>
                </div>
                <div class="small text-muted mt-1">Um documento deste tipo por veículo. O arquivo fica no Google Drive de ${EMAIL_REMETENTE} (privado).</div>
            </div>
        </div>`;
}

async function enviarRequerimento(){
    const input = document.getElementById('requerimentoArquivo');
    const arq = input.files && input.files[0];
    if(!arq){ alert('Escolha um arquivo PDF.'); return; }
    const {veiculoId, tipo} = requerimentoAtual;
    const v = (veiculosCache || []).find(x => x.id === veiculoId) || {};
    const antigo = requerimentoDe(veiculoId, tipo);
    const antigoFileId = antigo ? antigo.drive_file_id : null;
    if(antigo && !confirm(`Substituir "${antigo.nome_arquivo}" por "${arq.name}"? O arquivo antigo vai para a lixeira do Google Drive.`)) return;
    const btn = document.getElementById('btnEnviarRequerimento');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Enviando...';
    try {
        await obterTokenGoogle();   // primeiro passo, ainda dentro do clique
        await lerArquivoPdf(arq);
        const nome = `requerimento_${tipo}_${v.placa || veiculoId}_${Date.now()}_${arq.name}`.replace(/[\\/:*?"<>|]/g, '-');
        const up = await driveEnviarPdf(arq, nome);
        const dados = {
            veiculo_id: veiculoId, tipo, nome_arquivo: arq.name, tamanho: arq.size,
            drive_file_id: up.id, atualizado_em: new Date().toISOString(),
            usuario: localStorage.getItem('usuarioLogado') || null
        };
        const {error} = antigo
            ? await supabaseClient.from('veiculos_terceiros_requerimentos').update(dados).eq('id', antigo.id)
            : await supabaseClient.from('veiculos_terceiros_requerimentos').insert(dados);
        if(error){
            try { await driveLixeira(up.id); } catch(e){}
            throw new Error(error.message);
        }
        if(antigoFileId){ try { await driveLixeira(antigoFileId); } catch(e){} }
        await carregarRequerimentos();
        desenharModalRequerimento(antigo ? 'Documento substituído.' : 'Documento anexado.', 'success');
    } catch(e){
        desenharModalRequerimento('Não foi possível anexar: ' + meEsc(e.message), 'danger');
    }
}

async function visualizarRequerimento(){
    const reg = requerimentoDe(requerimentoAtual.veiculoId, requerimentoAtual.tipo);
    try { await obterTokenGoogle(); } catch(e){ alert('Não foi possível abrir o documento: ' + e.message); return; }
    const janela = window.open('', '_blank');
    try {
        const blob = await driveBaixar(reg.drive_file_id);
        const url = URL.createObjectURL(new Blob([blob], {type: 'application/pdf'}));
        if(janela) janela.location.href = url; else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
    } catch(e){
        if(janela) janela.close();
        alert('Não foi possível abrir o documento: ' + e.message);
    }
}

async function baixarRequerimento(){
    const reg = requerimentoDe(requerimentoAtual.veiculoId, requerimentoAtual.tipo);
    try {
        await obterTokenGoogle();
        const blob = await driveBaixar(reg.drive_file_id);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = reg.nome_arquivo;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch(e){
        alert('Não foi possível baixar o documento: ' + e.message);
    }
}

async function excluirRequerimento(){
    const reg = requerimentoDe(requerimentoAtual.veiculoId, requerimentoAtual.tipo);
    if(!confirm(`Excluir "${reg.nome_arquivo}"? Ele vai para a lixeira do Google Drive (recuperável por 30 dias).`)) return;
    try {
        try { await driveLixeira(reg.drive_file_id); } catch(e){
            if(!confirm('Não foi possível mover o arquivo para a lixeira do Drive (' + e.message + '). Remover mesmo assim só do sistema?')) return;
        }
        const {error} = await supabaseClient.from('veiculos_terceiros_requerimentos').delete().eq('id', reg.id);
        if(error) throw new Error(error.message);
        await carregarRequerimentos();
        desenharModalRequerimento('Documento excluído.', 'success');
    } catch(e){
        desenharModalRequerimento('Não foi possível excluir: ' + meEsc(e.message), 'danger');
    }
}

// Liga ao filtro por placa e ao carregamento da lista sem mexer em multas.js:
// envolve as funções globais filtrarPorPlaca() e carregar() de multas.js.
if(typeof filtrarPorPlaca === 'function'){
    const filtrarPorPlacaOriginal = filtrarPorPlaca;
    filtrarPorPlaca = function(){
        const r = filtrarPorPlacaOriginal.apply(this, arguments);
        atualizarBotoesRequerimento();
        return r;
    };
}
if(typeof carregar === 'function'){
    const carregarOriginal = carregar;
    carregar = async function(){
        const r = await carregarOriginal.apply(this, arguments);
        await carregarRequerimentos();
        return r;
    };
}
// checarLogin() (fim de multas.js) já pode ter chamado carregar() antes deste
// arquivo carregar - então busca os requerimentos uma vez aqui também.
if(localStorage.getItem('logado') === 'sim') carregarRequerimentos();
