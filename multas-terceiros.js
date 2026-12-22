// Lógica da página Multas – Carros de Terceiros (pedido do Sérgio, 2026-12-18).
// Login, logout e supabaseClient ficam em auth.js (compartilhado).
//
// Mesmo layout e mesmas funcionalidades da tela Cadastros > Multas (frota
// própria da Alugar), mas com armazenamento TOTALMENTE separado: veículos e
// multas de terceiros vivem em tabelas próprias (veiculos_terceiros,
// multas_terceiros, multas_terceiros_anexos, multas_terceiros_emails,
// veiculos_terceiros_requerimentos - ver sql/2026-12-multas-terceiros.sql),
// nunca nas tabelas `veiculos`/`multas` da frota. Isso significa que:
// - veículos de terceiros NÃO aparecem no inventário, faturamento, manutenção
//   ou relatórios da frota própria (eles não existem na tabela `veiculos`);
// - uma consulta DETRAN feita aqui nunca lê nem grava nada na aba Multas
//   normal, e vice-versa.
// Diferença de cadastro: aqui não há vínculo com cliente/contrato - cada
// veículo de terceiro já tem seu próprio dono (proprietario_nome/_email,
// cadastrados nesta mesma tela, botão "Cadastrar veículo de terceiro"), e é
// esse e-mail que recebe automaticamente as infrações novas, sem depender de
// Financeiro > Faturamento > Veículos e Contratos (que não existe aqui).
// Fora essa diferença de onde vem o destinatário do e-mail e de onde vem a
// lista de veículos, a lógica é a mesma da tela de Multas (multas.js) -
// cobrança de terceiros, confirmação por WhatsApp, Registro Pg Detran,
// código de barras, boleto, requerimentos, consulta DETRAN completa.

// Identifica esta página para o sistema de permissões (usuarios_rotinas) em auth.js.
const ROTINA_ATUAL = 'multas_terceiros';

let editandoId = null;

// Cache dos veículos de terceiros carregados (id, placa, proprietario_nome,
// proprietario_email, renavam, situacao), usado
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
// RECORREU e "(não informado)" não entram no relatório de cobrança de
// terceiros. Até 2026-12-08 isso desabilitava a própria caixa de seleção
// para essas multas; a pedido do Sérgio (2026-12-09) a seleção passou a ser
// única (também usada para o WhatsApp) e sem nenhuma restrição - qualquer
// multa pode ser marcada. cobrancaElegivel() agora só é usada para validar
// na hora de GERAR o relatório (ver gerarRelatorioCobranca()): se alguma
// multa inelegível estiver selecionada, a geração é bloqueada com um aviso
// pedindo pra desmarcá-la antes (ela continua liberada pra confirmação por
// WhatsApp normalmente).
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
// todas as multas visíveis no momento (respeitando o filtro por placa),
// sem nenhuma restrição de Indicada - serve tanto pra cobrança de terceiros
// quanto pro WhatsApp.
function selecionarTodosVisiveis(marcado){

    (listaExibidaAtual || []).forEach(m => {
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

// Atualiza os botões "Gerar relatório de cobrança", "Confirmar",
// "Confirmar recebimento (WhatsApp)" e "Limpar seleção", e o contador, de
// acordo com quantas multas estão marcadas (seleção única, sem restrição de
// Indicada) e se o relatório da seleção atual já foi gerado.
function atualizarBarraCobranca(){

    const qtd = multasSelecionadas.size;

    const btnGerar = document.getElementById('btnGerarRelatorioCobranca');
    const btnConfirmar = document.getElementById('btnConfirmarCobranca');
    const btnWhats = document.getElementById('btnWhatsappConfirmacao');
    const btnLimpar = document.getElementById('btnLimparSelecaoCobranca');
    const contador = document.getElementById('contadorSelecaoCobranca');

    if(btnGerar) btnGerar.disabled = qtd === 0;
    if(btnConfirmar) btnConfirmar.disabled = !ultimoRelatorioIds || ultimoRelatorioIds.length === 0;
    if(btnWhats) btnWhats.disabled = qtd === 0;
    const btnEmail = document.getElementById('btnEnviarMultasEmail');
    if(btnEmail) btnEmail.disabled = qtd === 0;
    if(btnLimpar) btnLimpar.classList.toggle('d-none', qtd === 0);
    if(contador) contador.textContent = qtd > 0
        ? `${qtd} multa${qtd > 1 ? 's' : ''} selecionada${qtd > 1 ? 's' : ''}`
        : '';

}

// Ajusta o estado (marcada / parcialmente marcada / desabilitada) da caixa
// de seleção do cabeçalho, de acordo com a lista atualmente exibida. Sem
// restrição de Indicada - considera todas as multas visíveis.
function atualizarCheckboxTodos(lista){

    const chkTodos = document.getElementById('selecionarTodosMultas');
    if(!chkTodos) return;

    const todas = lista || [];

    if(todas.length === 0){
        chkTodos.checked = false;
        chkTodos.indeterminate = false;
        chkTodos.disabled = true;
        return;
    }

    chkTodos.disabled = false;
    const marcados = todas.filter(m => multasSelecionadas.has(m.id)).length;
    chkTodos.checked = marcados === todas.length;
    chkTodos.indeterminate = marcados > 0 && marcados < todas.length;

}

// Monta e abre (em aba nova, já pronta pra imprimir ou salvar em PDF) o
// relatório de cobrança de terceiros com as multas marcadas.
function gerarRelatorioCobranca(){

    const selecionadas = multasCache.filter(m => multasSelecionadas.has(m.id));

    if(selecionadas.length === 0){
        alert('Selecione pelo menos uma multa para gerar o relatório.');
        return;
    }

    // A seleção é única (serve também pro WhatsApp) e não tem mais restrição
    // de Indicada - mas a fórmula de cobrança só está definida para SIM/NÃO.
    // Em vez de deixar essas multas entrarem erradas no relatório, bloqueia
    // a geração e pede pra desmarcá-las primeiro (elas continuam liberadas
    // pra confirmação por WhatsApp normalmente).
    const inelegiveis = selecionadas.filter(m => !cobrancaElegivel(m));
    if(inelegiveis.length > 0){
        const idsTexto = inelegiveis.map(m => m.id).join(', ');
        alert(`Não é possível gerar o relatório de cobrança: ${inelegiveis.length} multa${inelegiveis.length > 1 ? 's' : ''} selecionada${inelegiveis.length > 1 ? 's' : ''} (ID ${idsTexto}) está${inelegiveis.length > 1 ? 'ão' : ''} com Indicada RECORREU ou sem informação - só SIM ou NÃO têm fórmula de cobrança definida. Desmarque essa${inelegiveis.length > 1 ? 's' : ''} multa${inelegiveis.length > 1 ? 's' : ''} para gerar o relatório. Se a intenção era só confirmar o recebimento por WhatsApp, use o botão "Confirmar recebimento (WhatsApp)" com a seleção atual, sem gerar o relatório.`);
        return;
    }

    const linhas = selecionadas.map(m => ({
        veiculo: m.veiculos_terceiros
            ? [m.veiculos_terceiros.placa, m.veiculos_terceiros.proprietario_nome].filter(Boolean).join(' - ')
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
            .from('multas_terceiros')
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
// multa foi recebido. Na primeira versão isso usava uma seleção própria,
// separada da seleção de cobrança de terceiros (porque o WhatsApp não tinha
// a restrição de Indicada SIM/NÃO). A pedido do Sérgio (2026-12-09), as duas
// seleções foram unificadas: agora existe só UMA caixa de seleção por linha
// (multasSelecionadas, a mesma de cobrança de terceiros) e ela não tem mais
// nenhuma restrição de Indicada - qualquer multa pode ser marcada. Quem
// ainda depende de Indicada SIM/NÃO é só a geração do relatório de cobrança
// (ver cobrancaElegivel() e a validação em gerarRelatorioCobranca()); o
// WhatsApp usa a seleção inteira, sem filtro nenhum.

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
        placa: m.veiculos_terceiros?.placa || '(sem placa)'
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
// confirmação preenchida, a partir das multas marcadas na seleção (a mesma
// usada pela cobrança de terceiros). Como não há como o sistema saber se a
// mensagem foi de fato enviada (abre em outra aba/app), pedimos uma
// confirmação explícita logo depois de abrir - só aí a Data Email é gravada.
function confirmarRecebimentoWhatsapp(){

    const selecionadas = multasCache.filter(m => multasSelecionadas.has(m.id));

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
            .from('multas_terceiros')
            .update({data_email: hojeIso})
            .eq('id', m.id)
    ));

    const comErro = resultados.find(r => r.error);

    invalidarRelatorioGerado();
    multasSelecionadas.clear();

    await carregar();

    if(comErro){
        alert('Algumas multas podem não ter tido a Data Email atualizada: ' + comErro.error.message);
    } else {
        alert(`Data Email atualizada para hoje em ${selecionadas.length} multa${selecionadas.length > 1 ? 's' : ''}.`);
    }

}

// Preenche o <select> de veículos de terceiros, mostrando Placa - Proprietário.
// Mostra ativos e inativos (uma multa antiga pode ter sido de um veículo hoje
// inativo) - só a consulta DETRAN em lote filtra por situacao = 'ativo'.
async function carregarVeiculos(){

    const {data, error} = await supabaseClient
        .from('veiculos_terceiros')
        .select('id, placa, renavam, proprietario_nome, proprietario_email, situacao, observacoes, uf, proprietario_documento')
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
        const rotulo = [v.placa, v.proprietario_nome].filter(Boolean).join(' - ') + (v.situacao !== 'ativo' ? ' (inativo)' : '');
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
        .from('multas_terceiros')
        .select('*, veiculos_terceiros(placa, proprietario_nome, proprietario_email, situacao)')
        .order('data_infracao', {ascending: false});

    if(error){
        alert(error.message);
        return;
    }

    multasCache = data || [];

    // Anexos, histórico de e-mails e vínculos veículo x empresa (multas-email.js).
    if(typeof carregarDadosAnexosEmails === 'function'){
        await carregarDadosAnexosEmails();
    }

    // Tira da seleção da cobrança de terceiros qualquer id que não exista
    // mais na lista recarregada (ex: multa excluída por outro usuário).
    const idsValidos = new Set(multasCache.map(m => m.id));
    [...multasSelecionadas].forEach(id => {
        if(!idsValidos.has(id)) multasSelecionadas.delete(id);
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
            .map(m => m.veiculos_terceiros?.placa)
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
        ? multasCache.filter(m => m.veiculos_terceiros?.placa === placaFiltro)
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

        const veiculo = m.veiculos_terceiros
            ? [m.veiculos_terceiros.placa, m.veiculos_terceiros.proprietario_nome].filter(Boolean).join(' - ') + (m.veiculos_terceiros.situacao && m.veiculos_terceiros.situacao !== 'ativo' ? ' <span class="badge bg-secondary">inativo</span>' : '')
            : '<span class="text-danger">(sem veículo)</span>';

        const valorFmt = m.valor != null ? Number(m.valor).toLocaleString('pt-BR', {style:'currency', currency:'BRL'}) : '';
        const dataInfracaoFmt = m.data_infracao ? new Date(m.data_infracao + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const dataLimiteFmt = m.data_limite_defesa ? new Date(m.data_limite_defesa + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const dataEmailFmt = m.data_email ? new Date(m.data_email + 'T00:00:00').toLocaleDateString('pt-BR') : '';

        const indicadaCor = m.indicada === 'SIM' ? 'bg-success' : (m.indicada === 'RECORREU' ? 'bg-warning text-dark' : 'bg-secondary');
        const indicadaBadge = m.indicada ? `<span class="badge ${indicadaCor}">${m.indicada}</span>` : '';

        const marcado = multasSelecionadas.has(m.id);
        const tituloCheckbox = 'Selecionar esta multa (para o relatório de cobrança de terceiros e/ou confirmação por WhatsApp)';

        html += `
        <tr>
            <td>
                <input type="checkbox" class="form-check-input" ${marcado ? 'checked' : ''} title="${tituloCheckbox}" onchange="alternarSelecaoMulta(${m.id}, this.checked)">
            </td>
            <td>${m.id}</td>
            <td>${veiculo}</td>
            <td>${m.numero_auto ?? ''}</td>
            <td>${valorFmt}</td>
            <td>${dataInfracaoFmt}</td>
            <td>${dataLimiteFmt}</td>
            <td>${dataEmailFmt}</td>
            <td>${indicadaBadge}</td>
            <td>${typeof iconeCodigoBarras === 'function' ? iconeCodigoBarras(m) : ''}${typeof iconeBoleto === 'function' ? iconeBoleto(m) : ''}${m.registro_pg_detran ?? ''}</td>
            <td>${m.cobranca_terceiro ?? ''}</td>
            <td>${m.observacao ?? ''}</td>
            <td>
                <div class="d-flex gap-1 align-items-center">
                    <button class="btn btn-sm btn-outline-primary" title="Editar" onclick="editar(${m.id})"><i class="bi bi-pencil-square"></i></button>
                    ${typeof botoesAnexoEmail === 'function' ? botoesAnexoEmail(m) : ''}
                    <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluir(${m.id})"><i class="bi bi-trash"></i></button>
                </div>
            </td>
        </tr>
        `;

    });

    document.getElementById("lista").innerHTML = html;

    atualizarCheckboxTodos(listaExibidaAtual);
    atualizarBarraCobranca();

}

// ---------------------------------------------------------------- Registro Pg Detran (select + data do agendamento)
// Pedido do Sérgio (2026-12-17): trocar o campo livre "Registro Pg Detran" por
// um menu de seleção (PAGO / AGENDADO / AGUARDANDO) com um campo de data que
// aparece automaticamente - e é obrigatório - quando a opção é AGENDADO. O
// valor continua gravado como texto único em multas.registro_pg_detran (sem
// mudar o banco), no formato "AGENDADO DD/MM/AAAA" para manter a classificação
// de situacaoPagamentoDetran() (multas-codigo-barras.js) e a integração com o
// DETRAN (multas-detran.js) funcionando exatamente como antes.

// Mostra/esconde o campo de data conforme a opção escolhida no select.
function alternarDataAgendamentoDetran(){
    const sel = document.getElementById("registroPgDetran");
    const col = document.getElementById("colDataAgendamentoDetran");
    if(!sel || !col) return;
    col.classList.toggle('d-none', sel.value !== 'AGENDADO');
}

// Monta o texto final a gravar em registro_pg_detran a partir da seleção do
// menu e (quando AGENDADO) da data escolhida (yyyy-mm-dd, valor de <input type=date>).
// Chamar só depois de validar que, se selecao === 'AGENDADO', dataIso foi informada.
function comporRegistroPgDetran(selecao, dataIso){
    if(selecao === 'AGENDADO'){
        if(!dataIso) return '';
        const [ano, mes, dia] = dataIso.split('-');
        return `AGENDADO ${dia}/${mes}/${ano}`;
    }
    return selecao || '';
}

// Caminho inverso: a partir do texto hoje gravado (gerado pelo código acima,
// ou texto livre antigo como "AGENDADO 05/01", "AGENDADO 02/02/2026", "PAGO",
// "AGUARDANDO"), descobre que opção do menu marcar e, se der, a data a
// preencher (yyyy-mm-dd). Usa a mesma classificação de situacaoPagamentoDetran
// (PAGO / AGENDADO / senão pendente) para nunca divergir do ícone de código de
// barras e do alerta de boletos a pagar - só reaproveita em formato de menu.
function interpretarRegistroPgDetran(texto){
    const t = String(texto || '').trim();
    if(!t) return {selecao: '', dataIso: ''};
    const situacao = typeof situacaoPagamentoDetran === 'function' ? situacaoPagamentoDetran(t) : null;
    if(situacao === 'pago') return {selecao: 'PAGO', dataIso: ''};
    if(situacao === 'agendado'){
        const m = t.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
        if(m){
            const dia = m[1].padStart(2, '0');
            const mes = m[2].padStart(2, '0');
            const ano = m[3];
            return {selecao: 'AGENDADO', dataIso: `${ano}-${mes}-${dia}`};
        }
        // Formato antigo sem ano (ex.: "AGENDADO 05/01") - sem como saber o ano
        // com segurança; deixa a data em branco (o usuário terá que escolhê-la
        // para conseguir salvar de novo, já que agora é obrigatória).
        return {selecao: 'AGENDADO', dataIso: ''};
    }
    // 'pendente' cobre tanto AGUARDANDO quanto qualquer texto antigo não
    // reconhecido - mesma régua já usada pelo ícone vermelho/código de barras.
    return {selecao: 'AGUARDANDO', dataIso: ''};
}

async function editar(id){

    const {data, error} = await supabaseClient
        .from('multas_terceiros')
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
    const interpretadoRegistroPg = interpretarRegistroPgDetran(data.registro_pg_detran);
    document.getElementById("registroPgDetran").value = interpretadoRegistroPg.selecao;
    document.getElementById("dataAgendamentoDetran").value = interpretadoRegistroPg.dataIso;
    alternarDataAgendamentoDetran();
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
    document.getElementById("dataAgendamentoDetran").value = '';
    alternarDataAgendamentoDetran();
    document.getElementById("cobrancaTerceiro").value = '';
    document.getElementById("observacao").value = '';

    document.getElementById("btnSalvar").textContent = 'Salvar';
    document.getElementById("btnCancelar").classList.add('d-none');

}

async function excluir(id){

    const {data} = await supabaseClient
        .from('multas_terceiros')
        .select('numero_auto, veiculos_terceiros(placa)')
        .eq('id', id)
        .single();

    const infracao = data?.numero_auto || '(sem código)';
    const placa = data?.veiculos_terceiros?.placa || '';

    if(!confirm(`Excluir a multa #${id} - ${infracao}${placa ? ' (veículo ' + placa + ')' : ''}? Essa ação não pode ser desfeita.`)){
        return;
    }

    const {error} = await supabaseClient
        .from('multas_terceiros')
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
    const registroPgDetranSel = document.getElementById("registroPgDetran").value;
    const dataAgendamentoDetran = document.getElementById("dataAgendamentoDetran").value;
    const cobrancaTerceiro = document.getElementById("cobrancaTerceiro").value.trim();
    const observacao = document.getElementById("observacao").value.trim();

    if(!veiculoId){
        alert('Selecione o veículo (placa).');
        return;
    }

    if(registroPgDetranSel === 'AGENDADO' && !dataAgendamentoDetran){
        alert('Informe a data do agendamento para salvar com Registro Pg Detran = AGENDADO.');
        return;
    }

    const registroPgDetran = comporRegistroPgDetran(registroPgDetranSel, dataAgendamentoDetran);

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
            .from('multas_terceiros')
            .update(dados)
            .eq('id', editandoId));

    } else {

        ({error} = await supabaseClient
            .from('multas_terceiros')
            .insert(dados));

    }

    if(error){
        alert(error.message);
        return;
    }

    cancelarEdicao();

    carregar();

}

// ---------------------------------------------------------------- cadastro de veículos de terceiros
//
// Pedido do Sérgio (2026-12-18): botão "Cadastrar veículo de terceiro" com
// Placa, RENAVAM, Nome do proprietário, E-mail do proprietário, Observações
// e Situação (ativo/inativo), podendo editar e excluir. Como esta tela não
// tem (nem deve ter) nenhum vínculo com a tela "Veículos" da frota própria,
// o cadastro e a lista moram aqui mesmo, num modal único: a tabela de
// veículos já cadastrados em cima, o formulário de inclusão/edição embaixo -
// mesmo padrão de outros modais do sistema (anexos, requerimentos).
// Tabela: veiculos_terceiros (ver sql/2026-12-multas-terceiros.sql).

let veiculosTerceirosCacheCompleto = [];   // todos (ativos e inativos), para a tabela do modal
let editandoVeiculoTerceiroId = null;

// UFs com integração de consulta DETRAN conhecida (pedido do Sérgio, 2026-12).
// Usada no select de cadastro e, futuramente, para a consulta DETRAN decidir
// qual portal abrir a partir da UF do veículo.
const UFS_DETRAN_CONHECIDAS = ['SC', 'ES', 'MT', 'RS', 'DF', 'PR', 'RJ', 'GO', 'MS'];

async function carregarVeiculosTerceirosCompleto(){
    const {data, error} = await supabaseClient
        .from('veiculos_terceiros')
        .select('id, placa, renavam, proprietario_nome, proprietario_email, observacoes, situacao, uf, proprietario_documento')
        .order('placa');
    if(error){ alert(error.message); return; }
    veiculosTerceirosCacheCompleto = data || [];
}

function abrirCadastroVeiculosTerceiros(){
    editandoVeiculoTerceiroId = null;
    desenharModalVeiculosTerceiros();
    mostrarModal(garantirModal('modalVeiculosTerceiros', 'modal-lg'));
}

function desenharModalVeiculosTerceiros(msg, tipoMsg){
    const el = garantirModal('modalVeiculosTerceiros', 'modal-lg');

    const linhas = veiculosTerceirosCacheCompleto.map(v => `
        <tr>
            <td>${meEsc(v.placa)}</td>
            <td>${meEsc(v.renavam || '')}</td>
            <td>${meEsc(v.uf || '')}</td>
            <td>${meEsc(v.proprietario_nome || '')}</td>
            <td class="text-break">${meEsc(v.proprietario_email || '')}</td>
            <td><span class="badge ${v.situacao === 'ativo' ? 'bg-success' : 'bg-secondary'}">${v.situacao === 'ativo' ? 'Ativo' : 'Inativo'}</span></td>
            <td class="text-nowrap">
                <button class="btn btn-sm btn-outline-primary" title="Editar" onclick="editarVeiculoTerceiro(${v.id})"><i class="bi bi-pencil-square"></i></button>
                <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluirVeiculoTerceiro(${v.id})"><i class="bi bi-trash"></i></button>
            </td>
        </tr>`).join('');

    const v = editandoVeiculoTerceiroId ? veiculosTerceirosCacheCompleto.find(x => x.id === editandoVeiculoTerceiroId) : null;

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-car-front"></i> Veículos de Terceiros</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${msg ? `<div class="alert alert-${tipoMsg || 'info'} py-2">${msg}</div>` : ''}
            <div class="border rounded p-3 bg-light">
                <h6 class="mb-2">${v ? 'Editar veículo de terceiro' : 'Cadastrar veículo de terceiro'}</h6>
                <div class="row g-2">
                    <div class="col-12 col-md-3">
                        <label class="form-label mb-0 small">Placa *</label>
                        <input id="vtPlaca" class="form-control form-control-sm text-uppercase" maxlength="8" value="${meEsc(v?.placa || '')}">
                    </div>
                    <div class="col-12 col-md-3">
                        <label class="form-label mb-0 small">RENAVAM</label>
                        <input id="vtRenavam" class="form-control form-control-sm" value="${meEsc(v?.renavam || '')}">
                    </div>
                    <div class="col-6 col-md-2">
                        <label class="form-label mb-0 small">UF/Documento</label>
                        <select id="vtUf" class="form-select form-select-sm">
                            <option value="">(não informada)</option>
                            ${UFS_DETRAN_CONHECIDAS.map(uf => `<option value="${uf}" ${v?.uf === uf ? 'selected' : ''}>${uf}</option>`).join('')}
                            <option value="OUTRO" ${v?.uf && !UFS_DETRAN_CONHECIDAS.includes(v.uf) ? 'selected' : ''}>Outra UF</option>
                        </select>
                    </div>
                    <div class="col-6 col-md-4">
                        <label class="form-label mb-0 small">Situação</label>
                        <select id="vtSituacao" class="form-select form-select-sm">
                            <option value="ativo" ${(!v || v.situacao === 'ativo') ? 'selected' : ''}>Ativo</option>
                            <option value="inativo" ${(v && v.situacao !== 'ativo') ? 'selected' : ''}>Inativo</option>
                        </select>
                    </div>
                    <div class="col-12 col-md-6">
                        <label class="form-label mb-0 small">Nome do proprietário *</label>
                        <input id="vtProprietarioNome" class="form-control form-control-sm" value="${meEsc(v?.proprietario_nome || '')}">
                    </div>
                    <div class="col-12 col-md-6">
                        <label class="form-label mb-0 small">CPF/CNPJ do proprietário</label>
                        <input id="vtProprietarioDocumento" class="form-control form-control-sm" value="${meEsc(v?.proprietario_documento || '')}" placeholder="exigido pela consulta DETRAN em alguns estados (ex.: MT, RJ)">
                    </div>
                    <div class="col-12 col-md-6">
                        <label class="form-label mb-0 small">E-mail do proprietário *</label>
                        <input id="vtProprietarioEmail" type="email" class="form-control form-control-sm" value="${meEsc(v?.proprietario_email || '')}" placeholder="pode informar mais de um, separados por ;">
                    </div>
                    <div class="col-12">
                        <label class="form-label mb-0 small">Observações</label>
                        <textarea id="vtObservacoes" class="form-control form-control-sm" rows="2">${meEsc(v?.observacoes || '')}</textarea>
                    </div>
                </div>
                <div class="d-flex gap-2 mt-2">
                    <button class="btn btn-sm btn-primary" onclick="salvarVeiculoTerceiro()"><i class="bi bi-save"></i> ${v ? 'Atualizar' : 'Salvar'}</button>
                    ${v ? '<button class="btn btn-sm btn-outline-secondary" onclick="cancelarEdicaoVeiculoTerceiro()">Cancelar edição</button>' : ''}
                </div>
                <div class="small text-muted mt-1">É o e-mail do proprietário que recebe automaticamente as infrações novas encontradas na consulta DETRAN. O e-mail de infração aceita vários endereços separados por ponto e vírgula. A UF/Documento indica em qual estado o veículo é registrado e qual portal do DETRAN a consulta deve abrir.</div>
            </div>
            <div class="table-responsive mb-3 mt-3">
                <table class="table table-sm align-middle mb-0">
                    <thead><tr><th>Placa</th><th>RENAVAM</th><th>UF</th><th>Proprietário</th><th>E-mail</th><th>Situação</th><th>Ações</th></tr></thead>
                    <tbody>${linhas || '<tr><td colspan="7" class="text-muted">Nenhum veículo de terceiro cadastrado ainda.</td></tr>'}</tbody>
                </table>
            </div>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Fechar</button>
        </div>`;
}

function editarVeiculoTerceiro(id){
    editandoVeiculoTerceiroId = id;
    desenharModalVeiculosTerceiros();
}

function cancelarEdicaoVeiculoTerceiro(){
    editandoVeiculoTerceiroId = null;
    desenharModalVeiculosTerceiros();
}

async function salvarVeiculoTerceiro(){

    const placa = document.getElementById('vtPlaca').value.trim().toUpperCase();
    const renavam = document.getElementById('vtRenavam').value.trim();
    const ufSelecionada = document.getElementById('vtUf').value;
    const uf = ufSelecionada === 'OUTRO' ? null : (ufSelecionada || null);
    const situacao = document.getElementById('vtSituacao').value;
    const proprietarioNome = document.getElementById('vtProprietarioNome').value.trim();
    const proprietarioDocumento = document.getElementById('vtProprietarioDocumento').value.trim();
    const proprietarioEmailTexto = document.getElementById('vtProprietarioEmail').value.trim();
    const observacoes = document.getElementById('vtObservacoes').value.trim();

    if(!placa){ desenharModalVeiculosTerceiros('Informe a placa.', 'warning'); return; }
    if(!proprietarioNome){ desenharModalVeiculosTerceiros('Informe o nome do proprietário.', 'warning'); return; }

    const emails = typeof separarEmails === 'function' ? separarEmails(proprietarioEmailTexto) : proprietarioEmailTexto.split(/[;,\s]+/).filter(Boolean);
    if(emails.length === 0){ desenharModalVeiculosTerceiros('Informe pelo menos um e-mail do proprietário (é para lá que vão as infrações novas).', 'warning'); return; }
    const invalidos = typeof emailValidoMe === 'function' ? emails.filter(e => !emailValidoMe(e)) : [];
    if(invalidos.length){ desenharModalVeiculosTerceiros('E-mail(s) inválido(s): ' + invalidos.join(', '), 'warning'); return; }

    const duplicada = veiculosTerceirosCacheCompleto.find(v => v.placa === placa && v.id !== editandoVeiculoTerceiroId);
    if(duplicada && !confirm(`Já existe um veículo de terceiro cadastrado com a placa ${placa} (proprietário: ${duplicada.proprietario_nome || '?'}). Cadastrar mesmo assim?`)) return;

    const dados = {
        placa,
        renavam: renavam || null,
        uf,
        proprietario_nome: proprietarioNome,
        proprietario_documento: proprietarioDocumento || null,
        proprietario_email: emails.join('; '),
        observacoes: observacoes || null,
        situacao
    };

    let error;
    if(editandoVeiculoTerceiroId){
        ({error} = await supabaseClient.from('veiculos_terceiros').update(dados).eq('id', editandoVeiculoTerceiroId));
    } else {
        ({error} = await supabaseClient.from('veiculos_terceiros').insert(dados));
    }

    if(error){ desenharModalVeiculosTerceiros('Não foi possível salvar: ' + meEsc(error.message), 'danger'); return; }

    editandoVeiculoTerceiroId = null;
    await carregarVeiculosTerceirosCompleto();
    await carregarVeiculos();
    desenharModalVeiculosTerceiros('Veículo de terceiro salvo.', 'success');
}

async function excluirVeiculoTerceiro(id){

    const v = veiculosTerceirosCacheCompleto.find(x => x.id === id);
    if(!v) return;

    const {count} = await supabaseClient.from('multas_terceiros').select('id', {count: 'exact', head: true}).eq('veiculo_id', id);
    if(count > 0){
        desenharModalVeiculosTerceiros(`Não é possível excluir o veículo ${meEsc(v.placa)}: existem ${count} multa${count > 1 ? 's' : ''} cadastrada${count > 1 ? 's' : ''} para ele. Exclua ou transfira essas multas primeiro.`, 'danger');
        return;
    }

    if(!confirm(`Excluir o veículo de terceiro ${v.placa} (proprietário: ${v.proprietario_nome || '?'})? Essa ação não pode ser desfeita.`)) return;

    const {error} = await supabaseClient.from('veiculos_terceiros').delete().eq('id', id);
    if(error){ desenharModalVeiculosTerceiros('Não foi possível excluir: ' + meEsc(error.message), 'danger'); return; }

    if(editandoVeiculoTerceiroId === id) editandoVeiculoTerceiroId = null;
    await carregarVeiculosTerceirosCompleto();
    await carregarVeiculos();
    desenharModalVeiculosTerceiros('Veículo excluído.', 'success');
}

// Carrega a lista completa (ativos + inativos) junto com o resto da tela, para
// o modal de cadastro já abrir atualizado mesmo sem o usuário ter clicado nele antes.
if(typeof carregar === 'function' && !carregar.__veiculosTerceiros){
    const carregarOriginalVt = carregar;
    const carregarComVt = async function(){
        const r = await carregarOriginalVt.apply(this, arguments);
        await carregarVeiculosTerceirosCompleto();
        return r;
    };
    carregarComVt.__veiculosTerceiros = true;
    carregar = carregarComVt;   // eslint-disable-line no-global-assign
}

if(typeof module !== 'undefined' && module.exports){
    module.exports = {comporRegistroPgDetran, interpretarRegistroPgDetran};
} else {
    checarLogin();
}
