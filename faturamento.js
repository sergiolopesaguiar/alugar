// Lógica da página Financeiro > Faturamento.
// Login, logout e supabaseClient ficam em auth.js (compartilhado).
//
// Cada linha de faturamento representa uma fatura emitida para um contrato
// já cadastrado. O valor é auto-preenchido a partir do contrato ao
// selecioná-lo (contratos.valor), mas fica editável - pode haver reajuste ou
// cobrança parcial, diferente do valor "padrão" do contrato.
//
// Pedido do Sérgio: removido o campo "competência" (coluna comp, dropada do
// banco) - a tela agora tem um gerador de faturamento mensal em massa (ver
// gerarFaturamentoMes() no final deste arquivo) em vez de depender de
// competência digitada manualmente linha a linha.

// Identifica esta página para o sistema de permissões (usuarios_rotinas) em auth.js.
const ROTINA_ATUAL = 'faturamento';

let editandoId = null;
let todosContratos = []; // {id, valor, data_inicial, data_final, clientes:{nome,cpf_cnpj}} - carregado uma vez
let todosFaturamentos = []; // último retorno de carregar() - usado pelos ícones de nota (abrir salva / editar)

function descricaoContrato(c){
    const cliente = c.clientes?.nome || '(sem cliente)';
    const valor = c.valor != null ? Number(c.valor).toLocaleString('pt-BR', {style:'currency', currency:'BRL'}) : '';
    return `#${c.id} - ${cliente}${valor ? ' - ' + valor : ''}`;
}

async function carregarContratosDisponiveis(){

    // O select além do nome/CPF-CNPJ do cliente, agora também traz o endereço
    // completo - não é usado aqui, mas é reaproveitado por gerarNotaLocacao()
    // (seção "Nota de Locação" no final deste arquivo) para montar o bloco
    // DESTINATÁRIO sem precisar de uma segunda consulta.
    const {data, error} = await supabaseClient
        .from('contratos')
        .select('id, valor, data_inicial, data_final, clientes(nome, cpf_cnpj, cep, logradouro, numero_endereco, bairro, uf, cidade)')
        .order('id');

    const select = document.getElementById('contratoId');
    const selectNota = document.getElementById('notaContratoId');

    if(error){
        select.innerHTML = '<option value="" selected disabled>Erro ao carregar contratos</option>';
        if(selectNota) selectNota.innerHTML = '<option value="" selected disabled>Erro ao carregar contratos</option>';
        return;
    }

    todosContratos = data || [];

    let html = '<option value="" selected disabled>Selecione o contrato...</option>';

    todosContratos.forEach(c => {
        html += `<option value="${c.id}">${descricaoContrato(c)}</option>`;
    });

    select.innerHTML = html;
    if(selectNota) selectNota.innerHTML = html;

}

// Ao trocar o contrato selecionado, preenche o campo Valor com o valor do
// contrato - mas o usuário pode editar depois de preenchido.
function preencherValorDoContrato(){

    const id = Number(document.getElementById('contratoId').value);
    const contrato = todosContratos.find(c => c.id === id);

    if(contrato && contrato.valor != null){
        document.getElementById('valor').value = contrato.valor;
    }

}

function escFat(s){
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// Coluna "Nota" da lista de lançamentos: preenchida quando o lançamento foi
// criado por "Gerar Nota de Locação" (número, mês de referência e placas).
function celulaNotaFaturamento(f){
    if(!f.numero_nota) return f.tipo_nota === 'servico' ? `<span title="${escFat(f.placas || '')}">Serviço</span>` : '';
    let ref = '';
    if(f.mes_referencia){
        const [a, m] = f.mes_referencia.split('-').map(Number);
        if(a && m) ref = `ref. ${['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][m - 1]}/${a}`;
    }
    const venc = f.vencimento ? 'venc. ' + new Date(f.vencimento + 'T00:00:00').toLocaleDateString('pt-BR') : '';
    const detalhe = [ref, venc].filter(Boolean).join(' · ');
    return `<span title="${escFat(f.placas || '')}">${f.tipo_nota === 'servico' ? 'Serviço ' : ''}Nº ${escFat(f.numero_nota)}</span>` +
        (detalhe ? `<div class="small text-muted">${detalhe}</div>` : '');
}

async function carregar(){

    const {data, error} = await supabaseClient
        .from('faturamento')
        .select('*, contratos(id, valor, clientes(nome, cpf_cnpj)), clientes(nome, cpf_cnpj)')
        .order('id');

    if(error){
        alert(error.message);
        return;
    }

    todosFaturamentos = data || [];

    let html = '';

    data.forEach(f => {

        const cliente = f.contratos?.clientes?.nome ?? f.clientes?.nome ?? '';
        const dataFmt = f.data ? new Date(f.data + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const valor = f.valor != null ? Number(f.valor).toLocaleString('pt-BR', {style:'currency', currency:'BRL'}) : '';

        html += `
        <tr>
            <td>${f.id}</td>
            <td>${dataFmt}</td>
            <td class="text-nowrap">${celulaNotaFaturamento(f)}</td>
            <td>${f.id_contrato ? '#' + f.id_contrato : ''}</td>
            <td>${cliente}</td>
            <td>${valor}</td>
            <td>
                <div class="d-flex gap-1">
                    <button class="btn btn-sm btn-outline-primary" title="Editar" onclick="editar(${f.id})"><i class="bi bi-pencil-square"></i></button>
                    ${f.nota_html ? `<button class="btn btn-sm btn-outline-secondary" title="Abrir nota salva (para impressão)" onclick="abrirNotaSalva(${f.id})"><i class="bi bi-printer"></i></button>` : ''}
                    ${f.numero_nota ? `<button class="btn btn-sm btn-outline-info" title="Editar nota de ${f.tipo_nota === 'servico' ? 'serviço' : 'locação'}" onclick="editarNotaDoLancamento(${f.id})"><i class="bi bi-file-earmark-text"></i></button>` : ''}
                    <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluir(${f.id})"><i class="bi bi-trash"></i></button>
                </div>
            </td>
        </tr>
        `;

    });

    document.getElementById("lista").innerHTML = html;

}

// Reabre, numa nova aba, o arquivo exato (HTML) salvo no momento em que a
// nota foi gerada - pronto para imprimir/gerar PDF de novo, mesmo que dados
// do contrato/cliente/veículo tenham mudado depois (pedido do Sérgio:
// "arquivo salvo com a nota para futura impressão").
function abrirNotaSalva(id){

    const f = todosFaturamentos.find(x => x.id === id);

    if(!f || !f.nota_html){
        alert('Este lançamento não tem um arquivo de nota salvo (foi gerado antes desta funcionalidade, ou é um lançamento manual).');
        return;
    }

    const janela = window.open('', '_blank');

    if(!janela){
        alert('O navegador bloqueou a abertura da nova aba. Permita pop-ups para este site e tente de novo.');
        return;
    }

    janela.document.write(f.nota_html);
    janela.document.close();

}

// Reabre o formulário de geração (Nota de Locação ou Nota de Serviço) já
// preenchido com os dados salvos deste lançamento, para corrigir e gerar de
// novo - como o número da nota é o mesmo, salvarLancamentoDaNota() atualiza
// este mesmo lançamento em vez de duplicar.
function editarNotaDoLancamento(id){

    const f = todosFaturamentos.find(x => x.id === id);

    if(!f){
        alert('Lançamento não encontrado - recarregue a página e tente de novo.');
        return;
    }

    if(f.tipo_nota === 'servico'){
        if(typeof nsAbrirParaEdicao === 'function'){
            nsAbrirParaEdicao(f);
        } else {
            alert('A edição da Nota de Serviço não está disponível nesta página.');
        }
        return;
    }

    // Nota de Locação: restaura o modo (Contrato ou Placa) e os campos tal
    // como estavam na geração, usando nota_dados. Lançamentos antigos (sem
    // nota_dados, de antes desta funcionalidade) caem no modo Contrato com
    // os dados básicos do próprio lançamento.
    const d = f.nota_dados || {};

    if(d.modo === 'placa' && Array.isArray(d.linhas) && d.linhas.length && typeof vcVeiculo === 'function'){
        vcPlacasNota = d.linhas.map(l => l.veiculo_id).filter(vid => vcVeiculo(vid));
        document.getElementById('notaModoPlacas').checked = true;
        vcAlternarModoNota();
        vcPreencherPlacasNota();
    } else {
        document.getElementById('notaModoContrato').checked = true;
        vcAlternarModoNota();
        document.getElementById('notaContratoId').value = d.contratoId || f.id_contrato || '';
    }

    document.getElementById('notaMesReferencia').value = d.mesReferencia || f.mes_referencia || '';
    document.getElementById('notaDataEmissao').value = d.dataEmissao || f.data || '';
    document.getElementById('notaVencimento').value = d.vencimento || f.vencimento || '';
    document.getElementById('notaNumero').value = f.numero_nota || '';

    document.getElementById('notaCard').scrollIntoView({behavior: 'smooth', block: 'start'});

}

async function editar(id){

    const {data, error} = await supabaseClient
        .from('faturamento')
        .select('*')
        .eq('id', id)
        .single();

    if(error){
        alert(error.message);
        return;
    }

    editandoId = id;

    document.getElementById("data").value = data.data ?? '';
    document.getElementById("contratoId").value = data.id_contrato ?? '';
    document.getElementById("valor").value = data.valor ?? '';

    document.getElementById("btnSalvar").textContent = 'Atualizar';
    document.getElementById("btnCancelar").classList.remove('d-none');

    document.getElementById("contratoId").focus();

}

function cancelarEdicao(){

    editandoId = null;

    document.getElementById("data").value = '';
    document.getElementById("contratoId").value = '';
    document.getElementById("valor").value = '';

    document.getElementById("btnSalvar").textContent = 'Salvar';
    document.getElementById("btnCancelar").classList.add('d-none');

}

async function excluir(id){

    const {data} = await supabaseClient
        .from('faturamento')
        .select('data, contratos(clientes(nome))')
        .eq('id', id)
        .single();

    const cliente = data?.contratos?.clientes?.nome || '(sem cliente)';
    const dataFmt = data?.data ? new Date(data.data + 'T00:00:00').toLocaleDateString('pt-BR') : '(sem data)';

    if(!confirm(`Excluir a fatura #${id} - ${cliente} - ${dataFmt}? Essa ação não pode ser desfeita.`)){
        return;
    }

    const {error} = await supabaseClient
        .from('faturamento')
        .delete()
        .eq('id', id);

    if(error){
        alert(error.message);
        return;
    }

    if(editandoId === id){
        cancelarEdicao();
    }

    carregar();

}

async function salvar(){

    const dataValor = document.getElementById("data").value;
    const contratoId = document.getElementById("contratoId").value;
    const valorValor = document.getElementById("valor").value;

    if(!contratoId){
        alert('Selecione o contrato.');
        return;
    }

    const dados = {
        data: dataValor || null,
        id_contrato: Number(contratoId),
        valor: valorValor ? Number(valorValor) : null
    };

    let error;

    if(editandoId){

        ({error} = await supabaseClient
            .from('faturamento')
            .update(dados)
            .eq('id', editandoId));

    } else {

        ({error} = await supabaseClient
            .from('faturamento')
            .insert(dados));

    }

    if(error){
        alert(error.message);
        return;
    }

    cancelarEdicao();

    carregar();

}

document.addEventListener('DOMContentLoaded', () => {
    const comboContrato = document.getElementById('contratoId');
    if(comboContrato){
        comboContrato.addEventListener('change', preencherValorDoContrato);
    }

    // Mês de geração começa preenchido com o mês atual, por conveniência.
    const campoMes = document.getElementById('mesGeracao');
    if(campoMes){
        campoMes.value = new Date().toISOString().slice(0, 7);
    }

    // Nota de Locação: mês de referência e data de emissão começam
    // preenchidos (mês atual e hoje), por conveniência - ambos continuam
    // editáveis antes de gerar.
    const notaMes = document.getElementById('notaMesReferencia');
    if(notaMes){
        notaMes.value = new Date().toISOString().slice(0, 7);
    }

    const notaData = document.getElementById('notaDataEmissao');
    if(notaData){
        notaData.value = new Date().toISOString().slice(0, 10);
        notaData.addEventListener('change', atualizarNumeroNotaAuto);
    }

    const notaContratoSelect = document.getElementById('notaContratoId');
    if(notaContratoSelect){
        notaContratoSelect.addEventListener('change', atualizarNumeroNotaAuto);
    }
});

// ---------------------------------------------------------------------
// Seção "Veículos e Contratos": toda a lógica (listagem, indicadores e a
// administração completa de contratos, que antes ficava em Cadastros >
// Contratos) está em veiculos-contratos.js, carregado logo depois deste
// arquivo em faturamento.html.
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// Geração em massa: "Gerar faturamento do mês" (pedido do Sérgio, substitui
// o antigo campo de competência digitado linha a linha). Um contrato é
// considerado ativo NUM MÊS quando o período do contrato (data_inicial até
// data_final) tem qualquer sobreposição com aquele mês - contrato sem
// data_final é tratado como "em aberto" (segue ativo indefinidamente),
// contrato sem data_inicial é tratado como já ativo desde sempre.
//
// Decisão do Sérgio: sem checagem de duplicidade - rodar de novo no mesmo
// mês gera lançamentos duplicados de propósito, controle fica manual (por
// isso o aviso no confirm() abaixo).
// ---------------------------------------------------------------------

function contratosAtivosNoMes(anoMes){

    const [ano, mes] = anoMes.split('-').map(Number);
    const inicioMes = `${anoMes}-01`;
    const fimMes = new Date(ano, mes, 0).toISOString().slice(0, 10); // último dia do mês

    return todosContratos.filter(c => {
        const comecouAntesDoFimDoMes = !c.data_inicial || c.data_inicial <= fimMes;
        const naoTerminouAntesDoMes = !c.data_final || c.data_final >= inicioMes;
        return comecouAntesDoFimDoMes && naoTerminouAntesDoMes;
    });

}

async function gerarFaturamentoMes(){

    const mes = document.getElementById('mesGeracao').value;

    if(!mes){
        alert('Selecione o mês.');
        return;
    }

    const contratos = contratosAtivosNoMes(mes);

    if(contratos.length === 0){
        alert('Nenhum contrato ativo encontrado para este mês.');
        return;
    }

    const descricoes = contratos.map(descricaoContrato).join('\n');

    if(!confirm(`Gerar faturamento de ${contratos.length} contrato(s) ativo(s) em ${mes}?\n\n${descricoes}\n\nAtenção: rodar a geração de novo no mesmo mês cria lançamentos duplicados - não há checagem automática.`)){
        return;
    }

    const dataLancamento = `${mes}-01`;

    const linhas = contratos.map(c => ({
        data: dataLancamento,
        id_contrato: c.id,
        valor: c.valor ?? null
    }));

    const {error} = await supabaseClient
        .from('faturamento')
        .insert(linhas);

    if(error){
        alert('Erro ao gerar faturamento: ' + error.message);
        return;
    }

    alert(`${linhas.length} lançamento(s) de faturamento gerado(s) para ${mes}.`);

    carregar();

}

// ---------------------------------------------------------------------
// Nota de Locação (pedido do Sérgio, com um PDF-modelo real como exemplo):
// monta uma "Nota de Locação" do contrato escolhido - veículos e valores,
// no mesmo layout do modelo em papel usado pela empresa - e abre pronta
// para impressão/PDF numa aba nova.
//
// Número da nota e vencimento têm campo próprio no formulário (#notaNumero,
// #notaVencimento - pedido do Sérgio). O número é sugerido automaticamente a
// partir do contrato + data de emissão (gerarNumeroNota/
// atualizarNumeroNotaAuto), mas pode ser digitado manualmente. Os demais
// dados que não existem no banco (inscrição estadual, condição de
// pagamento) continuam vindo com um valor padrão e ficam editáveis direto
// no documento (contenteditable), sem precisar de colunas novas no banco.
// ---------------------------------------------------------------------

const MESES_PT = ['JANEIRO','FEVEREIRO','MARÇO','ABRIL','MAIO','JUNHO','JULHO',
    'AGOSTO','SETEMBRO','OUTUBRO','NOVEMBRO','DEZEMBRO'];

// Número da nota: AA (ano da emissão) + MM (mês da emissão) + ID do contrato
// (mínimo 2 dígitos) - mesmo padrão observado no modelo em papel do Sérgio
// (contrato #10, emitida em 10/2026 => nº 261010).
function gerarNumeroNota(contratoId, dataEmissaoIso){

    const d = new Date(dataEmissaoIso + 'T00:00:00');
    const ano2 = String(d.getFullYear()).slice(-2);
    const mes2 = String(d.getMonth() + 1).padStart(2, '0');
    const id2 = String(contratoId).padStart(2, '0');

    return `${ano2}${mes2}${id2}`;

}

// Preenche o campo "Número da nota" automaticamente a partir do contrato +
// data de emissão escolhidos, mas só quando o campo ainda está vazio ou
// contém o último valor que a própria função gerou - assim nunca sobrescreve
// um número digitado manualmente pelo usuário.
function atualizarNumeroNotaAuto(){

    const campoNumero = document.getElementById('notaNumero');
    if(!campoNumero) return;

    const porPlaca = document.getElementById('notaModoPlacas')?.checked;
    let contratoId = document.getElementById('notaContratoId').value;
    if(porPlaca){
        try { contratoId = vcDadosNotaPorPlacas(document.getElementById('notaMesReferencia').value || new Date().toISOString().slice(0, 7)).contratoId; }
        catch(e){ return; }
    }
    const dataEmissaoIso = document.getElementById('notaDataEmissao').value;

    if(!contratoId || !dataEmissaoIso) return;

    if(campoNumero.value && campoNumero.value !== campoNumero.dataset.auto) return;

    const numero = gerarNumeroNota(contratoId, dataEmissaoIso);
    campoNumero.value = numero;
    campoNumero.dataset.auto = numero;

}

function formatarEnderecoCliente(cliente){

    if(!cliente) return '';

    let endereco = cliente.logradouro || '';
    if(cliente.numero_endereco) endereco += (endereco ? ', ' : '') + cliente.numero_endereco;
    if(cliente.bairro) endereco += (endereco ? ' - ' : '') + cliente.bairro;

    return endereco;

}

// Monta a nota (mesmo layout preto/A4) para dois tipos:
//  - dados.tipo 'locacao' (padrão): linhas = veículos {placa, modelo, valorFmt}
//  - dados.tipo 'servico' (Nota de Serviço, pedido do Sérgio 2026-12-04):
//    linhas = serviços {descricao, valorFmt}, com o subtítulo
//    "SERVIÇO VEÍCULO <placa>" (dados.placa / dados.modelo).
function montarHtmlNotaLocacao(dados){

    const servico = dados.tipo === 'servico';
    const tituloNota = servico ? 'NOTA DE SERVIÇO' : 'NOTA DE LOCAÇÃO';
    const escNota = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    const linhasVeiculos = dados.linhas.map(l => `
        <tr>
            <td contenteditable="true">${servico ? escNota(l.descricao) : l.placa + (l.modelo ? ' - ' + l.modelo : '')}</td>
            <td class="valor" contenteditable="true">${l.valorFmt}</td>
        </tr>
    `).join('');

    const subtitulo = servico
        ? `SERVIÇO VEÍCULO ${escNota(dados.placa)}${dados.modelo ? ' - ' + escNota(dados.modelo) : ''}`
        : `LOCAÇÃO DE VEÍCULOS - MÊS DE ${dados.mesRefLabel}`;

    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${servico ? 'Nota de Serviço' : 'Nota de Locação'} Nº ${dados.numero}</title>
<style>
    /* Nota de Locação - somente PRETO (pedido do Sérgio, 2026-12-03): sem
       fundos coloridos, só texto e linhas pretas, para sair igual em
       qualquer impressora e no PDF. */
    *{ box-sizing:border-box; }
    body{ font-family:Arial, Helvetica, sans-serif; background:#e9ecef; margin:0; padding:24px; color:#000; }
    .toolbar{ width:210mm; max-width:100%; margin:0 auto 16px; display:flex; justify-content:flex-end; gap:8px; }
    .toolbar button{ padding:9px 18px; border:1px solid #000; border-radius:6px; font-size:14px; font-weight:600; cursor:pointer; }
    .btn-imprimir{ background:#000; color:#fff; }
    .btn-fechar{ background:#fff; color:#000; }
    /* Folha A4 (210 x 297 mm): na tela mostra a página inteira; na impressão
       ocupa exatamente uma folha. O quadro dos veículos estica para o total e
       a assinatura ficarem no pé da página. */
    .folha{ width:210mm; min-height:297mm; margin:0 auto; background:#fff; box-shadow:0 4px 18px rgba(0,0,0,.14); padding:14mm 14mm 12mm; color:#000; display:flex; flex-direction:column; font-size:13px; }
    .area-itens{ flex:1; display:flex; flex-direction:column; border:1px solid #000; min-height:60mm; }
    .area-itens table.itens{ border:0; }
    .topo{ display:flex; gap:16px; margin-bottom:18px; align-items:stretch; }
    .caixa{ border:1px solid #000; padding:12px 14px; }
    .caixa-empresa{ flex:1.15; }
    .caixa-nota{ flex:1; }
    .logo-alugar{ font-size:30px; font-weight:800; letter-spacing:.5px; line-height:1; }
    .logo-sub{ font-size:10px; letter-spacing:3px; margin-bottom:8px; }
    .caixa-empresa div.linha{ font-size:12px; line-height:1.6; }
    .nota-titulo{ display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:10px; gap:8px; }
    .nota-titulo h1{ font-size:20px; margin:0; letter-spacing:.3px; }
    .nota-numero{ border:1px solid #000; font-size:13px; font-weight:700; padding:3px 9px; white-space:nowrap; }
    .nota-linha{ font-size:12px; margin-top:8px; }
    .nota-linha b{ font-weight:700; }
    .barra{ border:1px solid #000; font-size:13px; font-weight:700; padding:7px 14px; letter-spacing:.5px; }
    .box-dest{ border:1px solid #000; border-top:0; padding:10px 14px 12px; margin-bottom:18px; font-size:13px; }
    .dest-linha{ display:flex; gap:24px; padding:4px 0; flex-wrap:wrap; }
    .dest-linha > span{ flex:1; min-width:160px; }
    .dest-linha b{ font-weight:700; }
    table.itens{ width:100%; border-collapse:collapse; font-size:13px; margin-bottom:0; border:1px solid #000; }
    table.itens thead th{ padding:8px 14px; text-align:left; font-size:13px; letter-spacing:.3px; border-bottom:1px solid #000; }
    table.itens thead th.valor{ text-align:right; width:130px; }
    table.itens td{ padding:7px 14px; border-bottom:1px solid #000; }
    table.itens td.valor{ text-align:right; white-space:nowrap; }
    .subcab td{ font-weight:700; }
    table.itens.sem-linhas tbody tr:not(.subcab) td{ border-bottom:0; padding-top:5px; padding-bottom:5px; }
    .linha-recibo{ text-align:center; font-size:12px; padding:9px; border:1px solid #000; border-top:0; }
    .barra-total{ display:flex; border:1px solid #000; border-top:0; font-weight:700; font-size:14px; }
    .barra-total > div{ padding:9px 14px; }
    .barra-total .rotulo{ flex:1; }
    .barra-total .tag, .barra-total .val{ border-left:1px solid #000; }
    .barra-total .val{ min-width:140px; text-align:right; }
    .rodape-fiscal{ text-align:center; font-size:11px; font-style:italic; padding:7px; border:1px solid #000; border-top:0; margin-bottom:18px; }
    .rodape{ display:flex; gap:0; border:1px solid #000; }
    .rodape-selo{ border-right:1px solid #000; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:13px; text-align:center; width:150px; padding:12px; }
    .rodape-texto{ flex:1; padding:14px 16px; font-size:12px; line-height:1.6; }
    .assinaturas{ display:flex; gap:40px; margin-top:34px; }
    .assinaturas .campo{ flex:1; border-top:1px solid #000; text-align:center; font-size:10px; padding-top:4px; letter-spacing:.5px; }
    [contenteditable="true"]:hover, [contenteditable="true"]:focus{ outline:1px dashed #000; }
    /* Muitos veículos: o script no fim da página aperta as linhas (compacta,
       depois compacta2) e, só se ainda não couber, reduz a escala - a nota
       sempre cabe numa folha A4. */
    .folha.compacta .topo{ margin-bottom:12px; }
    .folha.compacta .box-dest{ margin-bottom:12px; padding:6px 14px 8px; }
    .folha.compacta .dest-linha{ padding:2px 0; }
    .folha.compacta table.itens td{ padding:3px 14px; font-size:12px; }
    .folha.compacta .rodape-fiscal{ margin-bottom:12px; }
    .folha.compacta .assinaturas{ margin-top:22px; }
    .folha.compacta2{ padding:10mm 12mm 9mm; }
    .folha.compacta2 table.itens td{ padding:2px 14px; font-size:11px; }
    .folha.compacta2 .caixa{ padding:8px 12px; }
    .folha.compacta2 .rodape-texto{ padding:10px 14px; }
    /* Margem zero na página faz o Chrome/Edge NÃO imprimir os cabeçalhos e
       rodapés automáticos (data/hora, título, about:blank, nº da página),
       também no "Salvar como PDF". A margem de verdade fica no padding da
       .folha. */
    @page{ size:A4; margin:0; }
    @media print{
        html, body{ background:#fff; padding:0; margin:0; }
        .toolbar{ display:none; }
        /* 296mm (e não 297) evita uma 2ª página em branco por arredondamento. */
        .folha{ box-shadow:none; margin:0; width:210mm; min-height:296mm; }
        [contenteditable="true"]:hover, [contenteditable="true"]:focus{ outline:none; }
    }
</style>
</head>
<body>

    <div class="toolbar">
        <button class="btn-imprimir" onclick="window.print()">Imprimir / Salvar PDF</button>
        <button class="btn-fechar" onclick="window.close()">Fechar</button>
    </div>

    <div class="folha">

        <div class="topo">
            <div class="caixa caixa-empresa">
                <div class="logo-alugar">ALUGAR</div>
                <div class="logo-sub">RENT A CAR</div>
                <div class="linha"><b>SH SERVIÇOS DE TECNOLOGIA DA INFORMAÇÃO LTDA ME</b></div>
                <div class="linha">CNPJ: 01.181.453/0001-89</div>
                <div class="linha">Rua Celio Veiga, 510</div>
                <div class="linha">Barreiros: São José / SC - CEP: 88111-320</div>
            </div>
            <div class="caixa caixa-nota">
                <div class="nota-titulo">
                    <h1>${tituloNota}</h1>
                    <span class="nota-numero">Nº ${dados.numero}</span>
                </div>
                <div class="nota-linha"><b>NATUREZA DA OPERAÇÃO:</b> ${servico ? 'PRESTAÇÃO DE SERVIÇOS' : 'LOCAÇÃO DE VEÍCULOS'}</div>
                <div class="nota-linha"><b>DATA DA EMISSÃO:</b> ${dados.dataEmissaoFmt}</div>
            </div>
        </div>

        <div class="barra">DESTINATÁRIO</div>
        <div class="box-dest">
            <div class="dest-linha"><span><b>NOME:</b> <span contenteditable="true">${dados.nomeCliente}</span></span></div>
            <div class="dest-linha">
                <span><b>ENDEREÇO:</b> <span contenteditable="true">${dados.endereco}</span></span>
                <span><b>CEP:</b> <span contenteditable="true">${dados.cep}</span></span>
            </div>
            <div class="dest-linha">
                <span><b>MUNICÍPIO:</b> <span contenteditable="true">${dados.cidade}</span></span>
                <span><b>ESTADO:</b> <span contenteditable="true">${dados.uf}</span></span>
            </div>
            <div class="dest-linha">
                <span><b>CNPJ/CPF:</b> <span contenteditable="true">${dados.cnpj}</span></span>
                <span><b>INSCR. ESTADUAL:</b> <span contenteditable="true"></span></span>
            </div>
            <div class="dest-linha">
                <span><b>COND. PAGAMENTO:</b> <span contenteditable="true">BOLETO</span></span>
                <span><b>VENC.:</b> <span contenteditable="true">${dados.vencimentoFmt || ''}</span></span>
            </div>
        </div>

        <div class="area-itens">
        <table class="itens${servico ? ' sem-linhas' : ''}">
            <thead>
                <tr><th>DISCRIMINAÇÃO</th><th class="valor">VALOR</th></tr>
            </thead>
            <tbody>
                <tr class="subcab"><td colspan="2">${subtitulo}</td></tr>
                ${linhasVeiculos}
            </tbody>
        </table>
        </div>
        <div class="linha-recibo">Nota/Recibo de simples repasse de valores</div>
        <div class="barra-total">
            <div class="rotulo">NÃO TEM VALOR COMO RECIBO</div>
            <div class="tag">VALOR TOTAL</div>
            <div class="val">${dados.totalFmt}</div>
        </div>
        ${servico
            ? '<div style="margin-bottom:18px"></div>'
            : '<div class="rodape-fiscal">NÃO TRIBUTADA POR ISS CONFORME LEI COMPLEMENTAR Nº 116 DE 31 DE JULHO DE 2003</div>'}

        <div class="rodape">
            <div class="rodape-selo">NOTA DE<br>${servico ? 'SERVIÇO' : 'LOCAÇÃO'}</div>
            <div class="rodape-texto">
                <div contenteditable="true">${servico
                    ? `RECEBEMOS DA ALUGAR LOCADORA DE AUTOMÓVEIS LTDA, A NOTA DE SERVIÇO AO LADO NUMERADA, CORRESPONDENTE AOS SERVIÇOS NO VEÍCULO ${escNota(dados.placa)}.`
                    : 'RECEBEMOS DA ALUGAR LOCADORA DE AUTOMÓVEIS LTDA, A NOTA DE LOCAÇÃO AO LADO NUMERADA, CORRESPONDENTE À LOCAÇÃO DE VEÍCULOS.'}</div>
                <div class="assinaturas">
                    <div class="campo">DATA</div>
                    <div class="campo">ASSINATURA</div>
                </div>
            </div>
        </div>

    </div>

<script>
(function(){
    function enquadrar(){
        var f = document.querySelector('.folha');
        if(!f) return;
        f.classList.remove('compacta', 'compacta2');
        f.style.zoom = '';
        var limite = f.getBoundingClientRect().width * 297 / 210 - 4; // altura de uma A4
        function altura(){
            f.style.minHeight = '0';
            var a = f.getBoundingClientRect().height;
            f.style.minHeight = '';
            return a;
        }
        if(altura() > limite) f.classList.add('compacta');
        if(altura() > limite) f.classList.add('compacta2');
        // Último recurso: reduz a escala até caber (medindo de novo a cada passo).
        var zoom = 1;
        for(var i = 0; i < 8 && altura() > limite; i++){
            f.style.minHeight = '0';
            var h = f.getBoundingClientRect().height;
            f.style.minHeight = '';
            zoom = zoom * (limite / h) * 0.99;
            f.style.zoom = String(zoom);
            f.style.minHeight = '0';
            if(f.getBoundingClientRect().height <= limite){ f.style.minHeight = ''; break; }
            f.style.minHeight = '';
        }
    }
    window.addEventListener('load', enquadrar);
    window.addEventListener('beforeprint', enquadrar);
    document.addEventListener('input', function(){ setTimeout(enquadrar, 0); });
    enquadrar();
})();
</script>

</body>
</html>`;

}

async function gerarNotaLocacao(){

    const mesRef = document.getElementById('notaMesReferencia').value || new Date().toISOString().slice(0, 7);
    const porPlaca = document.getElementById('notaModoPlacas')?.checked;

    let contratoId;
    let contrato;
    let linhas;

    if(porPlaca){

        // Nota por placa (pedido do Sérgio): as placas escolhidas (ou os
        // veículos selecionados na tabela "Veículos e Contratos") viram as
        // linhas da nota. Todas precisam ser da mesma empresa; o
        // destinatário e o número da nota vêm do contrato delas.
        let dados;
        try {
            dados = vcDadosNotaPorPlacas(mesRef);
        } catch(e){
            alert(e.message);
            return;
        }
        contratoId = dados.contratoId;
        contrato = todosContratos.find(c => c.id === Number(contratoId));
        linhas = dados.linhas.map(l => ({
            ...l,
            valorFmt: l.valor.toLocaleString('pt-BR', {style:'currency', currency:'BRL'})
        }));

    } else {

        contratoId = document.getElementById('notaContratoId').value;

        if(!contratoId){
            alert('Selecione o contrato.');
            return;
        }

        contrato = todosContratos.find(c => c.id === Number(contratoId));

        if(!contrato){
            alert('Contrato não encontrado - recarregue a página e tente de novo.');
            return;
        }

        const {data: todosVinculos, error} = await supabaseClient
            .from('contratos_veiculos')
            .select('valor, data_inicio, data_fim, veiculo_id, veiculos(placa, modelo)')
            .eq('contrato_id', Number(contratoId));

        if(error){
            alert('Erro ao carregar os veículos do contrato: ' + error.message);
            return;
        }

        // Só entram na nota os veículos que estavam no contrato no mês de
        // referência. Vínculos encerrados (veículo retirado/Disponível) ficam
        // no histórico com data_fim preenchida - data_fim é exclusiva
        // ("disponível a partir de"), por isso data_fim > 1º dia do mês.
        const [anoRef, mesRefNum] = mesRef.split('-').map(Number);
        const inicioMesRef = `${mesRef}-01`;
        const fimMesRef = `${mesRef}-${String(new Date(anoRef, mesRefNum, 0).getDate()).padStart(2, '0')}`;
        const vinculos = (todosVinculos || []).filter(v =>
            (!v.data_inicio || v.data_inicio <= fimMesRef) &&
            (!v.data_fim || v.data_fim > inicioMesRef)
        );

        if(vinculos.length === 0){
            alert('Este contrato não tem veículos vinculados no mês de referência escolhido.');
            return;
        }

        // Valor próprio do veículo (contratos_veiculos.valor); se vazio,
        // divide o total do contrato igualmente entre os veículos.
        linhas = vinculos.map(v => {
            const valor = v.valor != null ? Number(v.valor) : (Number(contrato.valor || 0) / vinculos.length);
            return {
                veiculo_id: v.veiculo_id,
                placa: v.veiculos?.placa || '',
                modelo: v.veiculos?.modelo || '',
                valor,
                valorFmt: valor.toLocaleString('pt-BR', {style:'currency', currency:'BRL'})
            };
        });

    }

    if(!contrato){
        alert('Contrato não encontrado - recarregue a página e tente de novo.');
        return;
    }

    const total = linhas.reduce((soma, l) => soma + l.valor, 0);

    const mesRefValor = document.getElementById('notaMesReferencia').value || new Date().toISOString().slice(0, 7);
    const mesRefLabel = MESES_PT[Number(mesRefValor.split('-')[1]) - 1] || '';

    const dataEmissaoIso = document.getElementById('notaDataEmissao').value || new Date().toISOString().slice(0, 10);
    const dataEmissaoFmt = new Date(dataEmissaoIso + 'T00:00:00').toLocaleDateString('pt-BR');

    const numeroInformado = (document.getElementById('notaNumero').value || '').trim();
    const numero = numeroInformado || gerarNumeroNota(contratoId, dataEmissaoIso);

    const vencimentoIso = document.getElementById('notaVencimento').value;
    const vencimentoFmt = vencimentoIso ? new Date(vencimentoIso + 'T00:00:00').toLocaleDateString('pt-BR') : '';

    const cliente = contrato.clientes || {};

    const html = montarHtmlNotaLocacao({
        numero,
        dataEmissaoFmt,
        vencimentoFmt,
        mesRefLabel,
        nomeCliente: cliente.nome || '',
        endereco: formatarEnderecoCliente(cliente),
        cep: cliente.cep || '',
        cidade: cliente.cidade || '',
        uf: cliente.uf || '',
        cnpj: cliente.cpf_cnpj || '',
        linhas,
        totalFmt: total.toLocaleString('pt-BR', {style:'currency', currency:'BRL'})
    });

    const janela = window.open('', '_blank');

    if(!janela){
        alert('O navegador bloqueou a abertura da nova aba. Permita pop-ups para este site e tente de novo.');
        return;
    }

    janela.document.write(html);
    janela.document.close();

    // Salva a nota como lançamento em Financeiro > Faturamento (pedido do
    // Sérgio). Gerar de novo o mesmo número de nota atualiza o lançamento
    // existente em vez de duplicar. Também salva o HTML exato gerado
    // (nota_html, para reabrir e imprimir depois tal como ficou) e os dados
    // estruturados (nota_dados, para reabrir o formulário de edição).
    const notaDados = {
        modo: porPlaca ? 'placa' : 'contrato',
        contratoId: Number(contratoId),
        mesReferencia: mesRefValor,
        dataEmissao: dataEmissaoIso,
        vencimento: vencimentoIso,
        linhas: linhas.map(l => ({veiculo_id: l.veiculo_id, placa: l.placa, modelo: l.modelo, valor: l.valor}))
    };

    try {
        await salvarLancamentoDaNota({
            tipo: 'locacao',
            data: dataEmissaoIso,
            contratoId,
            total,
            numero,
            mes: mesRefValor,
            vencimento: vencimentoIso,
            placas: linhas.map(l => l.placa).filter(Boolean).join(', '),
            html,
            notaDados
        });
    } catch(e){
        alert('A nota foi gerada, mas não foi possível salvá-la em Faturamento: ' + e.message);
    }

    // Registra esta nota como a "Última Nota" de cada veículo dela (coluna
    // na tabela Veículos e Contratos).
    if(typeof vcRegistrarUltimaNota === 'function'){
        try {
            await vcRegistrarUltimaNota(linhas.map(l => l.veiculo_id), numero, dataEmissaoIso, mesRefValor);
        } catch(e){
            alert('A nota foi gerada, mas não foi possível registrar a última nota nos veículos: ' + e.message);
        }
    }

}

async function salvarLancamentoDaNota(d){

    // tipo 'locacao' | 'servico'. Mesmo número + mesmo tipo = atualiza o
    // lançamento existente (não duplica). Nota de Serviço pode não ter
    // contrato (veículo disponível): aí grava só o cliente (cliente_id).
    const tipo = d.tipo || 'locacao';
    const numero = d.numero != null && String(d.numero).trim() !== '' ? String(d.numero).trim() : null;
    const dados = {
        data: d.data || null,
        id_contrato: d.contratoId ? Number(d.contratoId) : null,
        cliente_id: d.clienteId ? Number(d.clienteId) : null,
        valor: Math.round(Number(d.total || 0) * 100) / 100,
        numero_nota: numero,
        tipo_nota: tipo,
        mes_referencia: d.mes || null,
        vencimento: d.vencimento || null,
        placas: d.placas || null,
        nota_html: d.html || null,
        nota_dados: d.notaDados || null
    };

    let existentes = [];
    if(numero){
        const busca = await supabaseClient
            .from('faturamento')
            .select('id')
            .eq('numero_nota', numero)
            .eq('tipo_nota', tipo)
            .order('id');
        if(busca.error) throw new Error(busca.error.message);
        existentes = busca.data || [];
    }

    let error;
    if(existentes && existentes.length > 0){
        ({error} = await supabaseClient.from('faturamento').update(dados).eq('id', existentes[0].id));
    } else {
        ({error} = await supabaseClient.from('faturamento').insert(dados));
    }
    if(error) throw new Error(error.message);

    await carregar();

}

checarLogin();
carregarContratosDisponiveis();
