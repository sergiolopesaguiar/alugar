// Lógica da página Cadastros > Multas.
// Login, logout e supabaseClient ficam em auth.js (compartilhado).
//
// Controle do histórico de multas de trânsito por veículo (placa), a partir
// da planilha "CADASTRO DE MULTAS" enviada pelo usuário. Cada linha guarda:
// Infração, Valor, Data da Infração, Data Limite pra Defesa, Data Email,
// Indicada (SIM/NÃO/RECORREU), Registro Pg Detran e Cobrança de Terceiro.
//
// Observação sobre a tabela "multas": ela já existia no banco (criada antes,
// vazia, sem nenhuma tela usando) com colunas pensadas para uma futura
// consulta automática de multas (numero_auto, orgao_autuador, etc). Em vez de
// apagar e recriar, esta tela reaproveita as colunas que já serviam para os
// mesmos dados - o campo "Infração" da planilha (um código, ex: P09NP001PF)
// é gravado na coluna existente numero_auto - e só foram adicionadas as
// colunas que faltavam: data_limite_defesa, data_email, indicada,
// registro_pg_detran, cobranca_terceiro e observacao.

// Identifica esta página para o sistema de permissões (usuarios_rotinas) em auth.js.
const ROTINA_ATUAL = 'multas';

let editandoId = null;

// Cache dos veículos carregados (id, placa, fabricante, modelo, renavam), usado
// por atualizarRenavamFiltro() para preencher o campo somente-leitura "Renavam"
// (ao lado do filtro por placa) sem precisar consultar o banco de novo.
let veiculosCache = [];

// Cache da última lista de multas carregada do banco (com o join de veiculos),
// usado pelo filtro por placa para reexibir a lista sem precisar consultar o
// banco de novo a cada troca do filtro.
let multasCache = [];

// ---------------------------------------------------------------- cobrança de terceiros
//
// Seleção de multas (pedido do Sérgio, 2026-12-06) para gerar um relatório
// de cobrança de terceiros com o valor final já calculado. É um recurso só
// de tela - não grava nada na tabela multas, nem mexe no campo de texto
// "Cobrança de Terceiro" que já existia. A seleção fica só em memória (se
// perde ao recarregar a página), do mesmo jeito que o filtro por placa.
let multasSelecionadas = new Set();

// Última lista efetivamente renderizada na tabela (já filtrada por placa),
// usada por selecionarTodosVisiveis()/limparSelecaoCobranca() para saber
// quais linhas marcar/desmarcar sem precisar refazer o filtro.
let listaExibidaAtual = [];

// Ids exatos da última vez que gerarRelatorioCobranca() abriu o relatório
// com sucesso. O botão "Confirmar" só fica habilitado enquanto isso não é
// nulo (ver invalidarRelatorioGerado()) - assim só dá pra confirmar a data
// de uma cobrança cujo relatório foi de fato gerado/revisado para a seleção
// atual, nunca pra uma seleção que mudou depois de gerar o relatório.
let ultimoRelatorioIds = null;

// Qualquer mudança na seleção invalida o relatório gerado anteriormente
// (se a seleção mudou, o relatório antigo não reflete mais o que será
// confirmado).
function invalidarRelatorioGerado(){
    ultimoRelatorioIds = null;
}

// Só multas com Indicada = SIM ou NÃO têm fórmula de cobrança definida -
// RECORREU e "(não informado)" não entram no relatório, então a caixa de
// seleção fica desabilitada nelas.
function cobrancaElegivel(m){
    return m.indicada === 'SIM' || m.indicada === 'NÃO';
}

// Calcula o valor final da cobrança de terceiro a partir do valor original
// da multa e do campo Indicada:
// - Indicada (SIM): (valor x 0,80) + 20
// - Não indicada (NÃO): (valor x 0,80) + (valor x 2)
// O arredondamento para 2 casas decimais acontece só no final, não antes.
function calcularValorCobranca(m){
    const valor = Number(m.valor) || 0;
    const bruto = m.indicada === 'SIM'
        ? (valor * 0.80) + 20
        : (valor * 0.80) + (valor * 2);
    return Math.round(bruto * 100) / 100;
}

// Marca ou desmarca uma multa na seleção da cobrança de terceiros (chamada
// pela caixa de seleção de cada linha da tabela).
function alternarSelecaoMulta(id, marcado){
    if(marcado){
        multasSelecionadas.add(id);
    } else {
        multasSelecionadas.delete(id);
    }
    invalidarRelatorioGerado();
    atualizarBarraCobranca();
    atualizarCheckboxTodos(listaExibidaAtual);
}

// Caixa de seleção do cabeçalho da tabela: marca ou desmarca de uma vez
// todas as multas elegíveis (Indicada SIM ou NÃO) que estão visíveis no
// momento (respeitando o filtro por placa).
function selecionarTodosVisiveis(marcado){

    listaExibidaAtual.filter(cobrancaElegivel).forEach(m => {
        if(marcado){
            multasSelecionadas.add(m.id);
        } else {
            multasSelecionadas.delete(m.id);
        }
    });

    invalidarRelatorioGerado();
    renderizarLista(listaExibidaAtual);

}

// Limpa toda a seleção da cobrança de terceiros (botão "Limpar seleção").
function limparSelecaoCobranca(){
    multasSelecionadas.clear();
    invalidarRelatorioGerado();
    renderizarLista(listaExibidaAtual);
}

// Atualiza os botões "Gerar relatório de cobrança", "Confirmar" e "Limpar
// seleção", e o contador, de acordo com quantas multas estão marcadas e se
// o relatório da seleção atual já foi gerado.
function atualizarBarraCobranca(){

    const qtd = multasSelecionadas.size;

    const btnGerar = document.getElementById('btnGerarRelatorioCobranca');
    const btnConfirmar = document.getElementById('btnConfirmarCobranca');
    const btnLimpar = document.getElementById('btnLimparSelecaoCobranca');
    const contador = document.getElementById('contadorSelecaoCobranca');

    if(btnGerar) btnGerar.disabled = qtd === 0;
    if(btnConfirmar) btnConfirmar.disabled = !ultimoRelatorioIds || ultimoRelatorioIds.length === 0;
    if(btnLimpar) btnLimpar.classList.toggle('d-none', qtd === 0);
    if(contador) contador.textContent = qtd > 0
        ? `${qtd} multa${qtd > 1 ? 's' : ''} selecionada${qtd > 1 ? 's' : ''}`
        : '';

}

// Ajusta o estado (marcada / parcialmente marcada / desabilitada) da caixa
// de seleção do cabeçalho, de acordo com a lista atualmente exibida.
function atualizarCheckboxTodos(lista){

    const chkTodos = document.getElementById('selecionarTodosMultas');
    if(!chkTodos) return;

    const elegiveis = (lista || []).filter(cobrancaElegivel);

    if(elegiveis.length === 0){
        chkTodos.checked = false;
        chkTodos.indeterminate = false;
        chkTodos.disabled = true;
        return;
    }

    chkTodos.disabled = false;
    const marcados = elegiveis.filter(m => multasSelecionadas.has(m.id)).length;
    chkTodos.checked = marcados === elegiveis.length;
    chkTodos.indeterminate = marcados > 0 && marcados < elegiveis.length;

}

// Monta e abre (em aba nova, já pronta pra imprimir ou salvar em PDF) o
// relatório de cobrança de terceiros com as multas marcadas.
function gerarRelatorioCobranca(){

    const selecionadas = multasCache.filter(m => multasSelecionadas.has(m.id));

    if(selecionadas.length === 0){
        alert('Selecione pelo menos uma multa (Indicada SIM ou NÃO) para gerar o relatório.');
        return;
    }

    const linhas = selecionadas.map(m => ({
        veiculo: m.veiculos
            ? [m.veiculos.placa, [m.veiculos.fabricante, m.veiculos.modelo].filter(Boolean).join(' ')].filter(Boolean).join(' - ')
            : '(sem veículo)',
        infracao: m.numero_auto || '',
        valorOriginal: Number(m.valor) || 0,
        indicada: m.indicada,
        valorFinal: calcularValorCobranca(m)
    }));

    const total = Math.round(linhas.reduce((s, l) => s + l.valorFinal, 0) * 100) / 100;

    const html = montarHtmlRelatorioCobranca(linhas, total);

    const janela = window.open('', '_blank');
    if(!janela){
        alert('O navegador bloqueou a abertura da nova aba. Permita pop-ups para este site e tente de novo.');
        return;
    }

    janela.document.write(html);
    janela.document.close();

    // Guarda exatamente quais multas entraram neste relatório - é isso que
    // o botão "Confirmar" grava depois. Qualquer mudança na seleção a
    // partir daqui invalida isso de novo (invalidarRelatorioGerado()).
    ultimoRelatorioIds = selecionadas.map(m => m.id);
    atualizarBarraCobranca();

}

// Chamada pelo botão "Confirmar" (só fica habilitado depois de gerar o
// relatório de cobrança para a seleção atual, sem mudar a seleção depois).
// Grava a data de hoje na coluna "Cobrança Terceiro" de cada multa que
// estava nesse relatório, acrescentando ao que já houver escrito ali (não
// apaga o texto antigo, ex: "B1") - assim a coluna passa a funcionar também
// como um histórico, discriminado por data, de quando a cobrança foi
// gerada/enviada para cada multa.
async function confirmarCobranca(){

    if(!ultimoRelatorioIds || ultimoRelatorioIds.length === 0){
        alert('Gere o relatório de cobrança primeiro - o relatório precisa refletir a seleção atual antes de confirmar.');
        return;
    }

    const alvos = multasCache.filter(m => ultimoRelatorioIds.includes(m.id));

    if(alvos.length === 0){
        alert('As multas deste relatório não existem mais - recarregue a página e tente de novo.');
        invalidarRelatorioGerado();
        atualizarBarraCobranca();
        return;
    }

    const hoje = new Date().toLocaleDateString('pt-BR');

    if(!confirm(`Confirmar a cobrança de ${alvos.length} multa${alvos.length > 1 ? 's' : ''}? Isso acrescenta a data de hoje (${hoje}) na coluna "Cobrança Terceiro" de cada uma.`)){
        return;
    }

    const resultados = await Promise.all(alvos.map(m => {
        const atual = (m.cobranca_terceiro || '').trim();
        const novo = atual ? `${atual} | ${hoje}` : hoje;
        return supabaseClient
            .from('multas')
            .update({cobranca_terceiro: novo})
            .eq('id', m.id);
    }));

    const comErro = resultados.find(r => r.error);

    invalidarRelatorioGerado();
    multasSelecionadas.clear();

    await carregar();

    if(comErro){
        alert('Algumas multas podem não ter sido atualizadas: ' + comErro.error.message);
    } else {
        alert(`Cobrança confirmada em ${alvos.length} multa${alvos.length > 1 ? 's' : ''} (${hoje}).`);
    }

}

// Monta o HTML autocontido (mesmo padrão das notas de Faturamento) do
// relatório de cobrança de terceiros: veículo/placa, infração, valor
// original, indicada e valor final de cada multa selecionada, mais o total.
function montarHtmlRelatorioCobranca(linhas, total){

    const fmt = n => Number(n).toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'});
    const hoje = new Date().toLocaleDateString('pt-BR');

    const linhasHtml = linhas.map(l => `
        <tr>
            <td>${l.veiculo}</td>
            <td>${l.infracao}</td>
            <td class="text-end">${fmt(l.valorOriginal)}</td>
            <td class="text-center">${l.indicada === 'SIM' ? 'Sim' : 'Não'}</td>
            <td class="text-end">${fmt(l.valorFinal)}</td>
        </tr>`).join('');

    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Relatório de Cobrança de Terceiros</title>
<style>
    /* margin 0 no @page: no Chrome/Edge, isso também remove o cabeçalho e
       rodapé que o navegador imprime (data, título, URL, número de página) -
       sem margem reservada, não sobra espaço pra eles. O espaçamento da
       página some aqui, então ele é recriado com padding no body. */
    @page { margin: 0; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; padding: 24px; }
    @media print {
        body { padding: 16mm 14mm; }
    }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .subtitulo { color: #555; font-size: 13px; margin-bottom: 20px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border: 1px solid #ccc; padding: 6px 8px; }
    th { background: #f0f0f0; text-align: left; }
    tfoot td { font-weight: bold; background: #f7f7f7; }
    .toolbar { margin-bottom: 20px; }
    .toolbar button { padding: 8px 16px; margin-right: 8px; font-size: 14px; cursor: pointer; }
    @media print { .toolbar { display: none !important; } }
</style>
</head>
<body>
    <div class="toolbar">
        <button onclick="window.print()">Imprimir / Salvar em PDF</button>
        <button onclick="window.close()">Fechar</button>
    </div>
    <h1>Relatório de Cobrança de Terceiros</h1>
    <div class="subtitulo">Gerado em ${hoje} - ${linhas.length} multa${linhas.length > 1 ? 's' : ''}</div>
    <table>
        <thead>
            <tr>
                <th>Veículo / Placa</th>
                <th>Infração</th>
                <th>Valor original</th>
                <th>Indicada</th>
                <th>Valor final da cobrança</th>
            </tr>
        </thead>
        <tbody>
            ${linhasHtml}
        </tbody>
        <tfoot>
            <tr>
                <td colspan="4" class="text-end">Total</td>
                <td class="text-end">${fmt(total)}</td>
            </tr>
        </tfoot>
    </table>
</body>
</html>`;

}

// ---------------------------------------------------------------- confirmação de recebimento por WhatsApp
//
// Pedido do Sérgio (2026-12-08): confirmar por WhatsApp que o e-mail da
// multa foi recebido. Diferente da seleção de cobrança de terceiros acima,
// aqui QUALQUER multa pode ser selecionada (não só Indicada SIM/NÃO) - a
// confirmação de recebimento de e-mail não depende de a multa já ter sido
// decidida como indicada ou não. Por isso é uma seleção e uma caixa de
// seleção totalmente separadas (multasSelecionadasWhats), em vez de
// reaproveitar multasSelecionadas: evita qualquer risco de uma multa
// RECORREU/"(não informado)" acabar entrando no relatório de cobrança só
// porque foi marcada para o WhatsApp.
let multasSelecionadasWhats = new Set();

function alternarSelecaoWhats(id, marcado){
    if(marcado){
        multasSelecionadasWhats.add(id);
    } else {
        multasSelecionadasWhats.delete(id);
    }
    atualizarBarraWhats();
    atualizarCheckboxTodosWhats(listaExibidaAtual);
}

// Caixa de seleção do cabeçalho: marca/desmarca todas as multas visíveis no
// momento (sem restrição de Indicada, ao contrário da de cobrança).
function selecionarTodosVisiveisWhats(marcado){

    (listaExibidaAtual || []).forEach(m => {
        if(marcado){
            multasSelecionadasWhats.add(m.id);
        } else {
            multasSelecionadasWhats.delete(m.id);
        }
    });

    renderizarLista(listaExibidaAtual);

}

function limparSelecaoWhats(){
    multasSelecionadasWhats.clear();
    renderizarLista(listaExibidaAtual);
}

function atualizarBarraWhats(){

    const qtd = multasSelecionadasWhats.size;

    const btn = document.getElementById('btnWhatsappConfirmacao');
    const btnLimpar = document.getElementById('btnLimparSelecaoWhats');
    const contador = document.getElementById('contadorSelecaoWhats');

    if(btn) btn.disabled = qtd === 0;
    if(btnLimpar) btnLimpar.classList.toggle('d-none', qtd === 0);
    if(contador) contador.textContent = qtd > 0
        ? `${qtd} multa${qtd > 1 ? 's' : ''} selecionada${qtd > 1 ? 's' : ''}`
        : '';

}

function atualizarCheckboxTodosWhats(lista){

    const chk = document.getElementById('selecionarTodosWhats');
    if(!chk) return;

    const todas = lista || [];

    if(todas.length === 0){
        chk.checked = false;
        chk.indeterminate = false;
        chk.disabled = true;
        return;
    }

    chk.disabled = false;
    const marcadas = todas.filter(m => multasSelecionadasWhats.has(m.id)).length;
    chk.checked = marcadas === todas.length;
    chk.indeterminate = marcadas > 0 && marcadas < todas.length;

}

// Monta a mensagem de confirmação de recebimento. Formatos:
// - 1 multa: frase exata pedida pelo Sérgio.
// - Várias multas do MESMO veículo: uma frase só, infrações separadas por
//   vírgula (e "e" antes da última).
// - Várias multas de veículos DIFERENTES: uma lista, uma linha por multa
//   com sua própria placa (não dá pra usar "do veículo de placa X" no
//   singular quando há mais de uma placa envolvida).
function montarMensagemWhatsapp(selecionadas){

    const linhas = selecionadas.map(m => ({
        infracao: m.numero_auto || '(sem código)',
        placa: m.veiculos?.placa || '(sem placa)'
    }));

    if(linhas.length === 1){
        const l = linhas[0];
        return `Por favor confirme o recebimento do e-mail referente à infração nº ${l.infracao}, do veículo de placa ${l.placa}. Você recebeu?`;
    }

    const placasUnicas = [...new Set(linhas.map(l => l.placa))];

    if(placasUnicas.length === 1){
        const numeros = linhas.map(l => l.infracao);
        const listaNumeros = numeros.length === 1
            ? numeros[0]
            : numeros.slice(0, -1).join(', ') + ' e ' + numeros[numeros.length - 1];
        return `Por favor confirme o recebimento dos e-mails referentes às infrações nº ${listaNumeros}, do veículo de placa ${placasUnicas[0]}. Você recebeu?`;
    }

    const detalhes = linhas.map(l => `- Infração nº ${l.infracao}, veículo placa ${l.placa}`).join('\n');
    return `Por favor confirme o recebimento dos e-mails referentes às seguintes infrações:\n${detalhes}\nVocê recebeu?`;

}

// Botão verde do WhatsApp: abre o WhatsApp (wa.me, sem número - o Sérgio
// escolhe o contato de dentro do próprio WhatsApp) já com a mensagem de
// confirmação preenchida, a partir das multas marcadas na coluna de
// seleção do WhatsApp. Como não há como o sistema saber se a mensagem foi
// de fato enviada (abre em outra aba/app), pedimos uma confirmação
// explícita logo depois de abrir - só aí a Data Email é gravada.
function confirmarRecebimentoWhatsapp(){

    const selecionadas = multasCache.filter(m => multasSelecionadasWhats.has(m.id));

    if(selecionadas.length === 0){
        alert('Selecione pelo menos uma multa para confirmar o recebimento por WhatsApp.');
        return;
    }

    const mensagem = montarMensagemWhatsapp(selecionadas);
    const url = 'https://wa.me/?text=' + encodeURIComponent(mensagem);

    const janela = window.open(url, '_blank');
    if(!janela){
        alert('O navegador bloqueou a abertura do WhatsApp. Permita pop-ups para este site e tente de novo.');
        return;
    }

    const hoje = new Date().toLocaleDateString('pt-BR');

    if(!confirm(`A mensagem foi enviada no WhatsApp? Confirmando, a Data Email de ${selecionadas.length} multa${selecionadas.length > 1 ? 's' : ''} será atualizada para hoje (${hoje}).`)){
        return;
    }

    atualizarDataEmailSelecionadas(selecionadas);

}

// Grava a data de hoje (formato ISO, AAAA-MM-DD, igual às outras colunas de
// data da tabela - a exibição em DD/MM/AAAA já é feita por renderizarLista)
// na coluna "Data Email" de cada multa confirmada por WhatsApp.
async function atualizarDataEmailSelecionadas(selecionadas){

    const hojeIso = new Date().toISOString().slice(0, 10);

    const resultados = await Promise.all(selecionadas.map(m =>
        supabaseClient
            .from('multas')
            .update({data_email: hojeIso})
            .eq('id', m.id)
    ));

    const comErro = resultados.find(r => r.error);

    multasSelecionadasWhats.clear();

    await carregar();

    if(comErro){
        alert('Algumas multas podem não ter tido a Data Email atualizada: ' + comErro.error.message);
    } else {
        alert(`Data Email atualizada para hoje em ${selecionadas.length} multa${selecionadas.length > 1 ? 's' : ''}.`);
    }

}

// Preenche o <select> de veículos, mostrando Placa - Fabricante Modelo.
// (mesma função usada em atividades.js, com o acréscimo do renavam)
async function carregarVeiculos(){

    const {data, error} = await supabaseClient
        .from('veiculos')
        .select('id, placa, fabricante, modelo, renavam')
        .order('placa');

    const select = document.getElementById('veiculoId');
    const valorAtual = select.value;

    if(error){
        select.innerHTML = '<option value="" selected disabled>Erro ao carregar veículos</option>';
        return;
    }

    veiculosCache = data || [];

    let html = '<option value="" selected disabled>Selecione o veículo</option>';

    veiculosCache.forEach(v => {
        const rotulo = [v.placa, [v.fabricante, v.modelo].filter(Boolean).join(' ')].filter(Boolean).join(' - ');
        html += `<option value="${v.id}">${rotulo}</option>`;
    });

    select.innerHTML = html;

    if(valorAtual){
        select.value = valorAtual;
    }

}

async function carregar(){

    await carregarVeiculos();

    const {data, error} = await supabaseClient
        .from('multas')
        .select('*, veiculos(placa, fabricante, modelo)')
        .order('data_infracao', {ascending: false});

    if(error){
        alert(error.message);
        return;
    }

    multasCache = data || [];

    // Tira da seleção da cobrança de terceiros qualquer id que não exista
    // mais na lista recarregada (ex: multa excluída por outro usuário).
    const idsValidos = new Set(multasCache.map(m => m.id));
    [...multasSelecionadas].forEach(id => {
        if(!idsValidos.has(id)) multasSelecionadas.delete(id);
    });
    [...multasSelecionadasWhats].forEach(id => {
        if(!idsValidos.has(id)) multasSelecionadasWhats.delete(id);
    });

    // Os dados podem ter mudado desde que o relatório foi gerado (outro
    // usuário editou uma multa, por exemplo) - não deixa confirmar algo que
    // não foi revisado nesta versão dos dados.
    invalidarRelatorioGerado();

    popularFiltroPlaca();
    filtrarPorPlaca();

}

// Preenche o <select> do filtro por placa com as placas distintas presentes
// na lista de multas carregada (multasCache), em ordem alfabética, mantendo a
// seleção atual (se ainda existir na nova lista).
function popularFiltroPlaca(){

    const select = document.getElementById('filtroPlaca');
    const valorAtual = select.value;

    const placas = [...new Set(
        multasCache
            .map(m => m.veiculos?.placa)
            .filter(Boolean)
    )].sort();

    let html = '<option value="">(Todas as placas)</option>';

    placas.forEach(placa => {
        html += `<option value="${placa}">${placa}</option>`;
    });

    select.innerHTML = html;

    if(placas.includes(valorAtual)){
        select.value = valorAtual;
    }

}

// Reexibe a tabela a partir de multasCache, aplicando o filtro por placa
// selecionado (ou a lista inteira, se nenhuma placa estiver selecionada), e
// atualiza o campo "Renavam" ao lado do filtro com o renavam do veículo
// filtrado.
function filtrarPorPlaca(){

    const placaFiltro = document.getElementById('filtroPlaca').value;

    const lista = placaFiltro
        ? multasCache.filter(m => m.veiculos?.placa === placaFiltro)
        : multasCache;

    renderizarLista(lista);
    atualizarRenavamFiltro(placaFiltro);

}

// Preenche o campo somente-leitura "Renavam" (ao lado do filtro por placa)
// com o renavam do veículo cuja placa está selecionada no filtro; limpa o
// campo se nenhuma placa estiver selecionada.
function atualizarRenavamFiltro(placa){

    const veiculo = veiculosCache.find(v => v.placa === placa);

    document.getElementById('renavamFiltro').value = veiculo?.renavam ?? '';

}

function renderizarLista(lista){

    listaExibidaAtual = lista || [];

    let html = '';

    (lista || []).forEach(m => {

        const veiculo = m.veiculos
            ? [m.veiculos.placa, [m.veiculos.fabricante, m.veiculos.modelo].filter(Boolean).join(' ')].filter(Boolean).join(' - ')
            : '<span class="text-danger">(sem veículo)</span>';

        const valorFmt = m.valor != null ? Number(m.valor).toLocaleString('pt-BR', {style:'currency', currency:'BRL'}) : '';
        const dataInfracaoFmt = m.data_infracao ? new Date(m.data_infracao + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const dataLimiteFmt = m.data_limite_defesa ? new Date(m.data_limite_defesa + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const dataEmailFmt = m.data_email ? new Date(m.data_email + 'T00:00:00').toLocaleDateString('pt-BR') : '';

        const indicadaCor = m.indicada === 'SIM' ? 'bg-success' : (m.indicada === 'RECORREU' ? 'bg-warning text-dark' : 'bg-secondary');
        const indicadaBadge = m.indicada ? `<span class="badge ${indicadaCor}">${m.indicada}</span>` : '';

        const elegivel = cobrancaElegivel(m);
        const marcado = multasSelecionadas.has(m.id);
        const tituloCheckbox = elegivel
            ? 'Selecionar para o relatório de cobrança de terceiros'
            : 'Só multas com Indicada SIM ou NÃO podem entrar no relatório de cobrança de terceiros';

        const marcadoWhats = multasSelecionadasWhats.has(m.id);

        html += `
        <tr>
            <td>
                <input type="checkbox" class="form-check-input" ${marcado ? 'checked' : ''} ${elegivel ? '' : 'disabled'} title="${tituloCheckbox}" onchange="alternarSelecaoMulta(${m.id}, this.checked)">
            </td>
            <td>${m.id}</td>
            <td>${veiculo}</td>
            <td>${m.numero_auto ?? ''}</td>
            <td>${valorFmt}</td>
            <td>${dataInfracaoFmt}</td>
            <td>${dataLimiteFmt}</td>
            <td>${dataEmailFmt}</td>
            <td>${indicadaBadge}</td>
            <td>${m.registro_pg_detran ?? ''}</td>
            <td>${m.cobranca_terceiro ?? ''}</td>
            <td>${m.observacao ?? ''}</td>
            <td>
                <div class="d-flex gap-1 align-items-center">
                    <div class="form-check m-0 d-flex align-items-center gap-1" title="Selecionar para confirmação de recebimento por WhatsApp">
                        <input type="checkbox" class="form-check-input m-0" ${marcadoWhats ? 'checked' : ''} onchange="alternarSelecaoWhats(${m.id}, this.checked)">
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="13" height="13" fill="#25D366"><path d="M13.601 2.326A7.854 7.854 0 0 0 7.994 0C3.627 0 .068 3.558.064 7.926c0 1.399.366 2.76 1.057 3.965L0 16l4.204-1.102a7.933 7.933 0 0 0 3.79.965h.004c4.368 0 7.926-3.558 7.93-7.93A7.898 7.898 0 0 0 13.6 2.326zM7.994 14.521a6.573 6.573 0 0 1-3.356-.92l-.24-.144-2.494.654.666-2.433-.156-.251a6.56 6.56 0 0 1-1.007-3.505c0-3.626 2.957-6.584 6.591-6.584a6.56 6.56 0 0 1 4.66 1.931 6.557 6.557 0 0 1 1.928 4.66c-.004 3.639-2.961 6.592-6.592 6.592zm3.615-4.934c-.197-.099-1.17-.578-1.353-.646-.182-.065-.315-.099-.445.099-.133.197-.513.646-.627.775-.114.133-.233.148-.43.05-.197-.1-.836-.308-1.592-.985-.59-.525-.985-1.175-1.103-1.372-.114-.198-.011-.304.088-.403.087-.088.197-.232.296-.346.1-.114.133-.198.198-.33.065-.134.034-.248-.015-.347-.05-.099-.445-1.076-.612-1.47-.16-.389-.323-.335-.445-.34-.114-.007-.247-.007-.38-.007a.729.729 0 0 0-.529.247c-.182.198-.691.677-.691 1.654 0 .977.71 1.916.81 2.049.098.133 1.394 2.132 3.383 2.992.47.205.84.326 1.129.418.475.152.904.129 1.246.08.38-.058 1.171-.48 1.336-.943.164-.464.164-.86.114-.943-.049-.084-.182-.133-.38-.232z"/></svg>
                    </div>
                    <button class="btn btn-sm btn-outline-primary" title="Editar" onclick="editar(${m.id})"><i class="bi bi-pencil-square"></i></button>
                    <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluir(${m.id})"><i class="bi bi-trash"></i></button>
                </div>
            </td>
        </tr>
        `;

    });

    document.getElementById("lista").innerHTML = html;

    atualizarCheckboxTodos(listaExibidaAtual);
    atualizarBarraCobranca();
    atualizarCheckboxTodosWhats(listaExibidaAtual);
    atualizarBarraWhats();

}

async function editar(id){

    const {data, error} = await supabaseClient
        .from('multas')
        .select('*')
        .eq('id', id)
        .single();

    if(error){
        alert(error.message);
        return;
    }

    editandoId = id;

    document.getElementById("veiculoId").value = data.veiculo_id ?? '';
    document.getElementById("infracao").value = data.numero_auto ?? '';
    document.getElementById("valor").value = data.valor ?? '';
    document.getElementById("dataInfracao").value = data.data_infracao ?? '';
    document.getElementById("dataLimiteDefesa").value = data.data_limite_defesa ?? '';
    document.getElementById("dataEmail").value = data.data_email ?? '';
    document.getElementById("indicada").value = data.indicada ?? '';
    document.getElementById("registroPgDetran").value = data.registro_pg_detran ?? '';
    document.getElementById("cobrancaTerceiro").value = data.cobranca_terceiro ?? '';
    document.getElementById("observacao").value = data.observacao ?? '';

    document.getElementById("btnSalvar").textContent = 'Atualizar';
    document.getElementById("btnCancelar").classList.remove('d-none');

    document.getElementById("veiculoId").focus();

}

function cancelarEdicao(){

    editandoId = null;

    document.getElementById("veiculoId").value = '';
    document.getElementById("infracao").value = '';
    document.getElementById("valor").value = '';
    document.getElementById("dataInfracao").value = '';
    document.getElementById("dataLimiteDefesa").value = '';
    document.getElementById("dataEmail").value = '';
    document.getElementById("indicada").value = '';
    document.getElementById("registroPgDetran").value = '';
    document.getElementById("cobrancaTerceiro").value = '';
    document.getElementById("observacao").value = '';

    document.getElementById("btnSalvar").textContent = 'Salvar';
    document.getElementById("btnCancelar").classList.add('d-none');

}

async function excluir(id){

    const {data} = await supabaseClient
        .from('multas')
        .select('numero_auto, veiculos(placa)')
        .eq('id', id)
        .single();

    const infracao = data?.numero_auto || '(sem código)';
    const placa = data?.veiculos?.placa || '';

    if(!confirm(`Excluir a multa #${id} - ${infracao}${placa ? ' (veículo ' + placa + ')' : ''}? Essa ação não pode ser desfeita.`)){
        return;
    }

    const {error} = await supabaseClient
        .from('multas')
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

    const veiculoId = document.getElementById("veiculoId").value;
    const infracao = document.getElementById("infracao").value.trim();
    const valor = document.getElementById("valor").value;
    const dataInfracao = document.getElementById("dataInfracao").value;
    const dataLimiteDefesa = document.getElementById("dataLimiteDefesa").value;
    const dataEmail = document.getElementById("dataEmail").value;
    const indicada = document.getElementById("indicada").value;
    const registroPgDetran = document.getElementById("registroPgDetran").value.trim();
    const cobrancaTerceiro = document.getElementById("cobrancaTerceiro").value.trim();
    const observacao = document.getElementById("observacao").value.trim();

    if(!veiculoId){
        alert('Selecione o veículo (placa).');
        return;
    }

    const dados = {
        veiculo_id: Number(veiculoId),
        numero_auto: infracao || null,
        valor: valor ? Number(valor) : null,
        data_infracao: dataInfracao || null,
        data_limite_defesa: dataLimiteDefesa || null,
        data_email: dataEmail || null,
        indicada: indicada || null,
        registro_pg_detran: registroPgDetran || null,
        cobranca_terceiro: cobrancaTerceiro || null,
        observacao: observacao || null
    };

    let error;

    if(editandoId){

        ({error} = await supabaseClient
            .from('multas')
            .update(dados)
            .eq('id', editandoId));

    } else {

        ({error} = await supabaseClient
            .from('multas')
            .insert(dados));

    }

    if(error){
        alert(error.message);
        return;
    }

    cancelarEdicao();

    carregar();

}

checarLogin();
