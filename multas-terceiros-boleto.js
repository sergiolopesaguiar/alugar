// Multas: ícone "Boleto" ao lado do Código de Barras, na coluna Registro Pg
// Detran (pedido do Sérgio, 2026-12-18) - complementa a consulta DETRAN:
// além de copiar o código de barras (multas-codigo-barras.js), guarda o PDF
// do próprio boleto, para não precisar entrar no DETRAN de novo na hora de
// pagar.
//
// - Reaproveita a mesma tabela/infraestrutura dos outros documentos
//   (multas_terceiros_anexos + Google Drive, já usada pelo clipe de "Auto de infração"/
//   "Requerimento" em multas-email.js): um boleto é só mais um anexo, com
//   tipo 'boleto'. Só pode existir UM anexo tipo 'boleto' por multa - anexar
//   de novo (automático ou manual) sempre SUBSTITUI o anterior (manda pra
//   lixeira do Drive), nunca duplica.
// - Preenchido automaticamente pela consulta DETRAN (multas-detran.js) quando
//   existe um débito em aberto (não PAGO/AGENDADO); também pode ser anexado/
//   substituído manualmente aqui (ex.: boleto de uma multa fora do fluxo
//   DETRAN, ou se o download automático não encontrar o botão certo no
//   portal).
// - Cor do ícone: cinza = nenhum boleto anexado; vermelho = anexado e
//   pendente de pagamento; verde = anexado e já PAGO; cinza (com ícone
//   preenchido) = anexado e AGENDADO - mesmo critério de cor já usado no
//   ícone de Código de Barras (situacaoPagamentoDetran, multas-codigo-barras.js).
// Depende de multas.js (multasCache/renderizarLista), multas-email.js
// (TIPOS_ANEXO, anexosPorMulta, obterTokenGoogle, driveEnviarPdf, driveBaixar,
// driveLixeira, nomeNoDrive, lerArquivoPdf, multaPorId, garantirModal,
// mostrarModal, esconderModal, meEsc, fmtTamanho, recarregarAnexosEmails,
// exigirRecursosEmail) e multas-codigo-barras.js (situacaoPagamentoDetran).

// ====================================================================== dados
function boletoDaMulta(multaId){
    return (anexosPorMulta.get(multaId) || []).find(a => a.tipo === 'boleto') || null;
}

// Anexa (ou substitui, se já houver um) o boleto da multa - Drive +
// multas_terceiros_anexos. Usado tanto pela consulta DETRAN automática quanto pelo
// anexo/substituição manual aqui no ícone. Não chama recarregarAnexosEmails
// nem redesenha nada - quem chamar cuida disso (deixa o chamador decidir
// quando atualizar a tela, já que a consulta DETRAN faz isso em lote).
async function anexarOuSubstituirBoleto(multa, arquivo){
    const existente = boletoDaMulta(multa.id);
    const up = await driveEnviarPdf(arquivo, nomeNoDrive(multa, 'boleto', arquivo.name));
    if(existente){
        const {error} = await supabaseClient.from('multas_terceiros_anexos').update({
            nome_arquivo: arquivo.name, tamanho: arquivo.size, drive_file_id: up.id,
            atualizado_em: new Date().toISOString(), usuario: localStorage.getItem('usuarioLogado') || null
        }).eq('id', existente.id);
        if(error){
            try { await driveLixeira(up.id); } catch(e){}
            throw new Error(error.message);
        }
        try { await driveLixeira(existente.drive_file_id); } catch(e){ /* o novo já está gravado; o antigo fica no Drive */ }
    } else {
        const {error} = await supabaseClient.from('multas_terceiros_anexos').insert({
            multa_id: multa.id, tipo: 'boleto', nome_arquivo: arquivo.name, tamanho: arquivo.size,
            drive_file_id: up.id, usuario: localStorage.getItem('usuarioLogado') || null
        });
        if(error){
            try { await driveLixeira(up.id); } catch(e){}
            throw new Error(error.message);
        }
    }
}

// ====================================================================== ícone (célula Registro Pg Detran)
function estadoIconeBoleto(m){
    const a = boletoDaMulta(m.id);
    if(!a) return {cor: 'btn-outline-secondary', icone: 'bi-receipt', titulo: 'Boleto: nenhum boleto anexado (clique para anexar manualmente)'};
    const s = situacaoPagamentoDetran(m.registro_pg_detran);
    if(s === 'pago') return {cor: 'btn-success', icone: 'bi-receipt-cutoff', titulo: 'Boleto: pago (fica anexado para consulta futura - clique para visualizar/baixar/imprimir/substituir)'};
    if(s === 'agendado') return {cor: 'btn-outline-secondary', icone: 'bi-receipt-cutoff', titulo: 'Boleto: pagamento agendado (clique para visualizar/baixar/imprimir/substituir)'};
    return {cor: 'btn-danger', icone: 'bi-receipt-cutoff', titulo: 'Boleto: pendente de pagamento (clique para visualizar/baixar/imprimir/substituir)'};
}

// Chamado por renderizarLista (multas.js), ao lado de iconeCodigoBarras, na
// célula "Registro Pg Detran".
function iconeBoleto(m){
    const e = estadoIconeBoleto(m);
    return `<button type="button" class="btn btn-sm ${e.cor} py-0 px-1 me-1 align-baseline" style="line-height:1.2" title="${e.titulo}" onclick="clicarIconeBoleto(${m.id})"><i class="bi ${e.icone}"></i></button>`;
}

// ====================================================================== modal
let boletoMultaAtual = null;

function clicarIconeBoleto(id){
    if(typeof exigirRecursosEmail === 'function' && !exigirRecursosEmail()) return;
    boletoMultaAtual = id;
    desenharModalBoleto();
    mostrarModal(garantirModal('modalBoletoMulta', ''));
}

function desenharModalBoleto(msg, tipoMsg){
    const el = garantirModal('modalBoletoMulta', '');
    const m = multaPorId(boletoMultaAtual) || {};
    const a = boletoDaMulta(boletoMultaAtual);
    const s = situacaoPagamentoDetran(m.registro_pg_detran);
    const situTexto = s === 'pago' ? 'PAGO' : (s === 'agendado' ? 'AGENDADO' : 'pendente de pagamento');

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-receipt"></i> Boleto – multa #${m.id ?? ''} ${m.numero_auto ? '(' + meEsc(m.numero_auto) + ')' : ''}</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${msg ? `<div class="alert alert-${tipoMsg || 'info'} py-2">${msg}</div>` : ''}
            <div class="small text-muted mb-2">${m.veiculos_terceiros?.placa ? meEsc(m.veiculos_terceiros.placa) + ' · ' : ''}Registro Pg Detran: ${meEsc(m.registro_pg_detran || '(vazio)')} (${situTexto})</div>
            ${a ? `
                <div class="border rounded p-2 mb-3">
                    <div class="fw-semibold text-break">${meEsc(a.nome_arquivo)}</div>
                    <div class="small text-muted">${fmtTamanho(a.tamanho)} · anexado em ${new Date(a.atualizado_em || a.criado_em).toLocaleDateString('pt-BR')}</div>
                </div>
                <div class="d-flex flex-wrap gap-2">
                    <button class="btn btn-outline-primary" onclick="visualizarAnexo(${a.id})"><i class="bi bi-eye"></i> Visualizar</button>
                    <button class="btn btn-outline-secondary" onclick="baixarAnexo(${a.id})"><i class="bi bi-download"></i> Baixar</button>
                    <button class="btn btn-outline-secondary" onclick="imprimirAnexoPdf(${a.id})"><i class="bi bi-printer"></i> Imprimir</button>
                    <button class="btn btn-outline-warning" onclick="substituirBoletoManual()"><i class="bi bi-arrow-repeat"></i> Substituir</button>
                    <button class="btn btn-outline-danger ms-auto" title="Excluir boleto anexado" onclick="excluirBoletoAtual()"><i class="bi bi-trash"></i></button>
                </div>
                <input id="boletoArquivoSubstituto" type="file" accept="application/pdf,.pdf" class="d-none">
            ` : `
                <div class="border rounded p-2 bg-light">
                    <label class="form-label mb-1 small">Nenhum boleto anexado ainda - anexe manualmente (PDF)</label>
                    <div class="d-flex gap-2">
                        <input id="boletoArquivoNovo" type="file" accept="application/pdf,.pdf" class="form-control form-control-sm">
                        <button id="btnAnexarBoleto" class="btn btn-sm btn-primary text-nowrap" onclick="anexarBoletoManual()"><i class="bi bi-upload"></i> Anexar</button>
                    </div>
                </div>
            `}
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Fechar</button>
        </div>`;
}

async function anexarBoletoManual(){
    const input = document.getElementById('boletoArquivoNovo');
    const arq = input && input.files && input.files[0];
    if(!arq){ desenharModalBoleto('Escolha um arquivo PDF antes de anexar.', 'warning'); return; }
    const btn = document.getElementById('btnAnexarBoleto');
    if(btn){ btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>'; }
    try {
        await lerArquivoPdf(arq);
        await obterTokenGoogle();
        const multa = multaPorId(boletoMultaAtual);
        await anexarOuSubstituirBoleto(multa, arq);
        await recarregarAnexosEmails();
        desenharModalBoleto('Boleto anexado.', 'success');
    } catch(e){
        desenharModalBoleto('Não foi possível anexar: ' + meEsc(e.message), 'danger');
    }
}

function substituirBoletoManual(){
    const a = boletoDaMulta(boletoMultaAtual);
    const input = document.getElementById('boletoArquivoSubstituto');
    input.value = '';
    input.onchange = async () => {
        const arq = input.files && input.files[0];
        if(!arq) return;
        if(!confirm(`Substituir o boleto "${a.nome_arquivo}" por "${arq.name}"? O arquivo antigo vai para a lixeira do Google Drive.`)) return;
        try {
            await lerArquivoPdf(arq);
            await obterTokenGoogle();
            const multa = multaPorId(boletoMultaAtual);
            await anexarOuSubstituirBoleto(multa, arq);
            await recarregarAnexosEmails();
            desenharModalBoleto('Boleto substituído.', 'success');
        } catch(e){
            desenharModalBoleto('Não foi possível substituir: ' + meEsc(e.message), 'danger');
        }
    };
    input.click();
}

async function excluirBoletoAtual(){
    const a = boletoDaMulta(boletoMultaAtual);
    if(!a) return;
    if(!confirm(`Excluir o boleto anexado ("${a.nome_arquivo}")? Ele vai para a lixeira do Google Drive (recuperável por 30 dias).`)) return;
    try {
        try { await driveLixeira(a.drive_file_id); } catch(e){
            if(!confirm('Não foi possível mover o arquivo para a lixeira do Drive (' + e.message + '). Remover mesmo assim só do sistema?')) return;
        }
        const {error} = await supabaseClient.from('multas_terceiros_anexos').delete().eq('id', a.id);
        if(error) throw new Error(error.message);
        await recarregarAnexosEmails();
        desenharModalBoleto('Boleto excluído.', 'success');
    } catch(e){
        desenharModalBoleto('Não foi possível excluir: ' + meEsc(e.message), 'danger');
    }
}

// Visualizar/Baixar já existem (genéricos, por id de anexo) em multas-email.js
// (visualizarAnexo/baixarAnexo). Só "Imprimir" é novo (nenhum documento do
// sistema tinha essa opção ainda) - abre o PDF numa aba e tenta imprimir.
async function imprimirAnexoPdf(id){
    const a = anexoPorId(id);
    if(!a) return;
    const janela = window.open('', '_blank');   // abre já (antes do await) para não ser bloqueado como pop-up
    try {
        await obterTokenGoogle();
        const blob = await driveBaixar(a.drive_file_id);
        const url = URL.createObjectURL(new Blob([blob], {type: 'application/pdf'}));
        if(janela){
            janela.location.href = url;
            // Nem todo navegador dispara "load" no visualizador nativo de PDF
            // do popup - tenta no load e, de qualquer jeito, de novo depois de
            // um tempo (pior caso: o usuário mesmo aperta Ctrl+P na aba aberta).
            janela.addEventListener('load', () => { try { janela.print(); } catch(e){} });
            setTimeout(() => { try { janela.print(); } catch(e){} }, 1200);
        } else {
            window.open(url, '_blank');
        }
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
    } catch(e){
        if(janela) janela.close();
        alert('Não foi possível abrir o boleto para impressão: ' + e.message);
    }
}
