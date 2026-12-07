// Lógica da página Veículos > Histórico de Manutenções.
// Login, logout e supabaseClient ficam em auth.js (compartilhado).
// Tabela manutencao_historico: veiculo_id (FK para veiculos.id), data, local,
// servico, km, valor, forma_pagamento, observacao, troca_oleo_km,
// troca_correia_km, reembolso, a_cobrar.
//
// Alerta "A COBRAR": agora é um campo manual (checkbox "A cobrar" no
// formulário), não é mais calculado automaticamente a partir de valor x
// reembolso. Ao criar um lançamento novo o checkbox já vem marcado (mesmo
// critério de antes, como sugestão), mas o usuário pode marcar ou
// desmarcar livremente, tanto ao criar quanto ao editar.
//
// Ao lado do combo de veículo (placa), mostramos Renavam/Ano/Motor do
// veículo selecionado (tabela veiculos - motor é um campo de texto livre,
// preenchido em Veículos). São só exibição aqui, não fazem parte do
// lançamento de manutenção.
//
// Botão principal do formulário: "Incluir Serviço" quando não está
// editando (insere um lançamento novo) e "Atualizar" quando está editando
// um lançamento existente (editandoId preenchido).
//
// Confirmações de segurança:
// - Atualizar (editar um lançamento existente): pede confirmação simples
//   antes de gravar, para evitar atualização/perda de dados sem querer.
// - Excluir: pede uma senha (0777) antes de apagar - não é criptografia
//   nem controle de acesso real, só uma trava extra contra clique
//   acidental no ícone de lixeira.
//
// Aba "Alerta 'A Cobrar'" (nova): lista, numa aba separada da de
// Lançamentos, TODOS os lançamentos de manutencao_historico com
// a_cobrar = true de todos os veículos (não só do veículo selecionado),
// para o Sérgio enxergar de uma vez só tudo que ainda falta cobrar sem
// precisar abrir veículo por veículo. Tem filtro por placa (client-side),
// total geral, e ações rápidas: "Editar" (vai para a aba Lançamentos com o
// veículo e o lançamento já abertos) e "Marcar como já cobrado" (desmarca
// a_cobrar direto dali). carregarACobrar()/renderizarACobrar() cuidam da
// consulta e do desenho dessa aba; a contagem aparece como badge no botão
// da aba.
//
// Regra "Local = ERNANI" (2026-12): quando o campo Local do lançamento
// contém "ERNANI" (sem distinguir maiúsculas/acento - localEhErnani();
// cobre tanto "ERNANI"/"ERNANI VEICULOS" quanto frases já usadas no
// histórico real, como "OFICINA ERNANI"), ao INCLUIR um serviço novo (não
// ao editar um já existente) o sistema pede o nº da OS e, se informado,
// cadastra automaticamente essa OS em "Serviços Pendentes" do
// Controle Ernani Veículos (tabela ernani_servicos, mesmo fornecedor
// ERNANI usado naquela tela - localizado por nome, não por id fixo).
// Exige que o campo Valor esteja preenchido (senão não há o que cobrar).
// Um aviso visual (#dicaErnaniOs) aparece embaixo do formulário assim que
// o usuário digita "ERNANI" no campo Local, antes mesmo de salvar.

//
// Alertas automáticos de manutenção (verificarNecessidadeManutencao e
// verificarNecessidadeManutencaoCorreia):
// logo após INSERIR um lançamento novo com KM informado, comparamos esse
// KM com o maior troca_oleo_km / troca_correia_km já registrado para o
// veículo (excluindo o próprio lançamento recém-inserido). Se a diferença
// passar de 9000km (óleo) ou 50000km (correia dentada), o veículo precisa
// de manutenção: criamos automaticamente uma atividade "AGENDAR OFICINA"
// (status "Pendente", data_previsao = hoje, observacao identificando qual
// manutenção) na tabela atividades, vinculada ao veículo e ao condutor
// atual (condutores.veiculo_id com data_fim nula). Não dispara ao editar
// um lançamento existente, só ao incluir um novo, e não duplica se já
// existir uma atividade "AGENDAR OFICINA" pendente com a mesma observacao
// para o veículo (a checagem de duplicidade é por observacao, não só por
// tipo_atividade, para que um alerta de óleo pendente não impeça a criação
// de um alerta de correia dentada para o mesmo veículo, e vice-versa).

// Identifica esta página para o sistema de permissões (usuarios_rotinas) em auth.js.
const ROTINA_ATUAL = 'historico_manutencoes';

let editandoId = null;
let veiculoSelecionadoId = null;

// Dados (renavam/ano/motor) de cada veículo, indexados por id, para exibir
// ao lado da placa sem precisar buscar de novo a cada troca de veículo.
let veiculosInfo = {};

// Preenche o <select> de veículos, mostrando Placa - Fabricante Modelo
// (mesmo padrão de atividades.js/manutencao.js).
async function carregarVeiculos(){

    const {data, error} = await supabaseClient
        .from('veiculos')
        .select('id,placa,fabricante,modelo,renavam,ano,motor')
        .order('placa');

    if(error){
        alert(error.message);
        return;
    }

    const select = document.getElementById('veiculoId');
    const valorAtual = select.value;

    let html = '<option value="" selected disabled>Selecione o veículo</option>';

    veiculosInfo = {};

    (data || []).forEach(v => {
        const descricao = [v.fabricante, v.modelo].filter(Boolean).join(' ');
        const rotulo = [v.placa, descricao].filter(Boolean).join(' - ');
        html += `<option value="${v.id}">${rotulo}</option>`;
        veiculosInfo[v.id] = {renavam: v.renavam, ano: v.ano, motor: v.motor, placa: v.placa, descricao: descricao};
    });

    select.innerHTML = html;

    if(valorAtual){
        select.value = valorAtual;
    }

}

// Mostra Renavam/Ano/Motor do veículo selecionado ao lado da placa.
function atualizarInfoVeiculo(veiculoId){
    const info = veiculosInfo[veiculoId] || {};
    document.getElementById('infoRenavam').textContent = info.renavam || '-';
    document.getElementById('infoAno').textContent = info.ano || '-';
    document.getElementById('infoMotor').textContent = info.motor || '-';
}

function formatarMoeda(valor){
    const numero = Number(valor) || 0;
    return numero.toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'});
}

// Um lançamento fica "A COBRAR" quando o campo manual a_cobrar está marcado.
function estaACobrar(m){
    return m.a_cobrar === true;
}

async function carregar(){

    await carregarVeiculos();

    if(veiculoSelecionadoId){
        document.getElementById('veiculoId').value = veiculoSelecionadoId;
    }

    await carregarHistorico();
    await carregarACobrar();

}

// Chamado ao trocar o veículo selecionado no combo.
async function aoTrocarVeiculo(){
    veiculoSelecionadoId = document.getElementById('veiculoId').value;
    cancelarEdicao();
    await carregarHistorico();
}

async function carregarHistorico(){

    const veiculoId = document.getElementById('veiculoId').value;
    veiculoSelecionadoId = veiculoId || null;

    atualizarInfoVeiculo(veiculoId);

    const resumo = document.getElementById('resumoVeiculo');

    if(!veiculoId){
        document.getElementById('lista').innerHTML = '';
        resumo.classList.add('d-none');
        return;
    }

    const {data, error} = await supabaseClient
        .from('manutencao_historico')
        .select('*')
        .eq('veiculo_id', veiculoId)
        .order('data', {ascending: false});

    if(error){
        alert(error.message);
        return;
    }

    let totalGasto = 0;
    let totalPendente = 0;
    let html = '';

    (data || []).forEach(m => {

        const valor = Number(m.valor) || 0;
        totalGasto += valor;

        const aCobrar = estaACobrar(m);
        if(aCobrar){
            totalPendente += valor;
        }

        const dataFmt = m.data ? new Date(m.data + 'T00:00:00').toLocaleDateString('pt-BR') : '';
        const alertaHtml = aCobrar
            ? '<span class="badge text-bg-danger">&#9888; A COBRAR</span>'
            : '';

        html += `

        <tr class="${aCobrar ? 'table-danger' : ''}">

            <td>${dataFmt}</td>
            <td>${m.local ?? ''}</td>
            <td>${m.servico ?? ''}</td>
            <td>${m.km ?? ''}</td>
            <td>${m.valor !== null && m.valor !== undefined ? formatarMoeda(m.valor) : ''}</td>
            <td>${m.forma_pagamento ?? ''}</td>
            <td>${m.observacao ?? ''}</td>
            <td>${m.troca_oleo_km ?? ''}</td>
            <td>${m.troca_correia_km ?? ''}</td>
            <td>${m.reembolso !== null && m.reembolso !== undefined ? formatarMoeda(m.reembolso) : ''}</td>
            <td>${alertaHtml}</td>
            <td>
                <div class="d-flex gap-1">
                    <button class="btn btn-sm btn-outline-primary" title="Editar" onclick="editar(${m.id})"><i class="bi bi-pencil-square"></i></button>
                    <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluir(${m.id})"><i class="bi bi-trash"></i></button>
                </div>
            </td>

        </tr>

        `;

    });

    document.getElementById('lista').innerHTML = html;

    document.getElementById('totalGasto').textContent = formatarMoeda(totalGasto);
    document.getElementById('totalPendente').textContent = formatarMoeda(totalPendente);
    resumo.classList.remove('d-none');

}

// Aba "Alerta 'A Cobrar'": lista, em um só lugar, os lançamentos de
// manutenção com a_cobrar = true de TODOS os veículos (não só do veículo
// selecionado na aba Lançamentos), para o Sérgio não precisar abrir veículo
// por veículo procurando o que ainda falta cobrar. acobrarDados guarda o
// resultado cru da última consulta; renderizarACobrar() aplica o filtro por
// placa (puramente no cliente, sem nova consulta) e desenha a tabela.
let acobrarDados = [];

async function carregarACobrar(){

    const {data, error} = await supabaseClient
        .from('manutencao_historico')
        .select('*')
        .eq('a_cobrar', true)
        .order('data', {ascending: false});

    if(error){
        alert(error.message);
        return;
    }

    acobrarDados = data || [];

    const badge = document.getElementById('badgeACobrarQtd');
    if(badge){
        if(acobrarDados.length){
            badge.textContent = acobrarDados.length;
            badge.classList.remove('d-none');
        } else {
            badge.classList.add('d-none');
        }
    }

    renderizarACobrar();

}

function renderizarACobrar(){

    const filtroInput = document.getElementById('filtroACobrarPlaca');
    const filtro = (filtroInput ? filtroInput.value : '').trim().toUpperCase();

    let totalGeral = 0;
    let html = '';

    // Ordenado por placa (pedido do Sérgio) em vez da ordem de data que vem
    // da consulta - a cópia evita reordenar acobrarDados em si (que precisa
    // continuar na ordem original para outros usos futuros).
    const linhasOrdenadas = acobrarDados.slice().sort((a, b) => {
        const placaA = (veiculosInfo[a.veiculo_id] || {}).placa || '';
        const placaB = (veiculosInfo[b.veiculo_id] || {}).placa || '';
        return placaA.localeCompare(placaB, 'pt-BR');
    });

    linhasOrdenadas.forEach(m => {

        const info = veiculosInfo[m.veiculo_id] || {};
        const placa = info.placa || '';

        if(filtro && !placa.toUpperCase().includes(filtro)){
            return;
        }

        const valor = Number(m.valor) || 0;
        totalGeral += valor;

        const dataFmt = m.data ? new Date(m.data + 'T00:00:00').toLocaleDateString('pt-BR') : '';

        html += `

        <tr>

            <td><strong>${placa}</strong></td>
            <td>${info.descricao || ''}</td>
            <td>${dataFmt}</td>
            <td>${m.local ?? ''}</td>
            <td>${m.servico ?? ''}</td>
            <td>${m.km ?? ''}</td>
            <td>${m.valor !== null && m.valor !== undefined ? formatarMoeda(m.valor) : ''}</td>
            <td>${m.forma_pagamento ?? ''}</td>
            <td>${m.observacao ?? ''}</td>
            <td>
                <div class="d-flex gap-1">
                    <button class="btn btn-sm btn-outline-primary" title="Editar" onclick="editarDaAbaACobrar(${m.veiculo_id}, ${m.id})"><i class="bi bi-pencil-square"></i></button>
                    <button class="btn btn-sm btn-outline-success" title="Marcar como já cobrado" onclick="marcarComoCobrado(${m.id})"><i class="bi bi-check2"></i></button>
                </div>
            </td>

        </tr>

        `;

    });

    document.getElementById('listaACobrar').innerHTML = html || '<tr><td colspan="10" class="text-center text-muted py-3">Nenhum serviço a cobrar.</td></tr>';
    document.getElementById('totalACobrarGeral').textContent = formatarMoeda(totalGeral);

}

// Ação "Editar" dentro da aba "Alerta 'A Cobrar'": muda para a aba
// Lançamentos, seleciona o veículo correspondente e abre o lançamento para
// edição — reaproveitando aoTrocarVeiculo()/editar() já existentes.
async function editarDaAbaACobrar(veiculoId, registroId){

    const tabBtn = document.getElementById('tab-lancamentos');
    if(tabBtn && window.bootstrap){
        bootstrap.Tab.getOrCreateInstance(tabBtn).show();
    }

    document.getElementById('veiculoId').value = veiculoId;
    await aoTrocarVeiculo();
    await editar(registroId);

}

// Ação "Marcar como já cobrado": desmarca o alerta (a_cobrar = false) direto
// a partir da aba "Alerta 'A Cobrar'", sem precisar abrir o veículo e editar
// o lançamento manualmente. Atualiza as duas listas (a cobrar e, se o
// veículo correspondente estiver selecionado na aba Lançamentos, o
// histórico dele também).
async function marcarComoCobrado(id){

    if(!confirm('Marcar este serviço como já cobrado? Ele vai sair da lista de "Alerta \'A Cobrar\'".')){
        return;
    }

    const {error} = await supabaseClient
        .from('manutencao_historico')
        .update({a_cobrar: false})
        .eq('id', id);

    if(error){
        alert(error.message);
        return;
    }

    await carregarACobrar();
    await carregarHistorico();

}

// ---------------------------------------------------------------------
// Regra "Local = ERNANI" -> cadastro automático de OS em Controle Ernani
// Veículos (ver comentário no topo do arquivo).

function localEhErnani(local){
    const l = String(local || '').trim().toUpperCase();
    // Contém "ERNANI" em vez de exigir texto exato: o Sérgio pediu a regra
    // para "ERNANI" ou "ERNANI VEICULOS", mas os lançamentos já existentes
    // no histórico usam frases como "OFICINA ERNANI" / "OFICINA ERNANI
    // VOLTA..." - um match exato nunca dispararia no uso real da tela.
    return l.includes('ERNANI');
}

// Mostra/esconde a dica embaixo do formulário assim que o usuário digita
// "ERNANI" no campo Local, antes de salvar.
function atualizarDicaErnani(){
    const dica = document.getElementById('dicaErnaniOs');
    if(!dica){ return; }
    dica.classList.toggle('d-none', !localEhErnani(document.getElementById('local').value));
}

function mostrarAvisoHistorico(texto, tipo){
    const el = document.getElementById('avisoHistorico');
    if(!el){ return; }
    el.className = 'alert py-1 px-2 small mb-2 alert-' + (tipo || 'info');
    el.textContent = texto;
    el.classList.remove('d-none');
    clearTimeout(mostrarAvisoHistorico._t);
    mostrarAvisoHistorico._t = setTimeout(() => el.classList.add('d-none'), 9000);
}

// Id do fornecedor ERNANI em cadastro de Fornecedores, localizado por nome
// (mesmo critério usado em controle-ernani.js) e guardado em cache nesta
// página - evita consultar de novo a cada serviço incluído.
let ernaniFornecedorId = null;

async function obterFornecedorErnaniId(){
    if(ernaniFornecedorId){ return ernaniFornecedorId; }
    const {data, error} = await supabaseClient
        .from('fornecedores')
        .select('id, nome')
        .ilike('nome', '%ERNANI%')
        .limit(1);
    if(error || !data || !data.length){ return null; }
    ernaniFornecedorId = data[0].id;
    return ernaniFornecedorId;
}

// Chamada só ao INCLUIR um serviço novo (não ao editar) com Local = ERNANI.
// Pede o nº da OS e, se informado (e não duplicado para este fornecedor),
// cadastra automaticamente em ernani_servicos - mesmas colunas usadas pelo
// formulário "SERVIÇOS PENDENTES" de controle-ernani.js.
async function registrarOsErnaniAutomatica(dados, veiculoId){

    if(!dados.valor){
        mostrarAvisoHistorico('Serviço registrado no histórico. Para cadastrar automaticamente a OS em Controle Ernani Veículos, informe também o campo Valor.', 'info');
        return;
    }

    const fornecedorId = await obterFornecedorErnaniId();
    if(!fornecedorId){
        mostrarAvisoHistorico('Serviço registrado no histórico, mas não foi possível localizar o terceiro "ERNANI" no cadastro de Fornecedores para gerar a OS automaticamente. Cadastre manualmente em Controle Ernani Veículos.', 'warning');
        return;
    }

    const info = veiculosInfo[veiculoId] || {};

    let numero = prompt('Local "ERNANI": informe o nº da OS para registrar automaticamente em Controle Ernani Veículos > Serviços Pendentes (deixe em branco para não registrar agora):', '');

    if(numero === null || !numero.trim()){
        if(numero !== null){
            mostrarAvisoHistorico('Serviço registrado no histórico, mas a OS não foi cadastrada em Controle Ernani Veículos (nº da OS não informado). Você pode cadastrar depois por lá.', 'warning');
        }
        return;
    }

    numero = numero.trim();

    // Evita duplicar o nº da OS para o mesmo fornecedor (mesma checagem de
    // controle-ernani.js); tenta até 3 vezes antes de desistir.
    for(let tentativas = 0; tentativas < 3; tentativas++){

        const {data: existentes} = await supabaseClient
            .from('ernani_servicos')
            .select('id')
            .eq('fornecedor_id', fornecedorId)
            .eq('numero_os', numero)
            .limit(1);

        if(!existentes || !existentes.length){
            break;
        }

        numero = prompt(`Já existe uma OS "${numero}" cadastrada para ERNANI em Controle Ernani Veículos. Informe outro número (ou deixe em branco para não cadastrar agora):`, '');

        if(numero === null || !numero.trim()){
            mostrarAvisoHistorico('Serviço registrado no histórico, mas a OS não foi cadastrada em Controle Ernani Veículos (número já existente). Cadastre manualmente por lá com outro número.', 'warning');
            return;
        }

        numero = numero.trim();

    }

    const dadosOs = {
        fornecedor_id: fornecedorId,
        numero_os: numero,
        data: dados.data || null,
        veiculo_id: Number(veiculoId),
        veiculo: info.descricao || null,
        placa: info.placa || null,
        descricao: dados.servico || null,
        valor_total: dados.valor,
        valor_pago_inicial: 0,
        criado_por: (localStorage.getItem('usuarioLogado') || '') + ' (via Histórico de Veículos)'
    };

    const {data: inserida, error} = await supabaseClient
        .from('ernani_servicos')
        .insert(dadosOs)
        .select('id')
        .single();

    if(error){
        mostrarAvisoHistorico('Serviço registrado no histórico, mas houve um erro ao cadastrar a OS em Controle Ernani Veículos: ' + error.message, 'danger');
        return;
    }

    // Falha no histórico de Controle Ernani não deve incomodar o usuário
    // aqui; só avisa no console (mesmo padrão de registrarHistorico em
    // controle-ernani.js).
    const {error: erroHist} = await supabaseClient.from('ernani_historico').insert({
        servico_id: inserida.id,
        fornecedor_id: String(fornecedorId),
        acao: 'cadastrou OS (via Histórico de Veículos)',
        usuario: localStorage.getItem('usuarioLogado') || '',
        depois: dadosOs
    });
    if(erroHist){ console.warn('Histórico do Controle Ernani não gravado:', erroHist.message); }

    mostrarAvisoHistorico(`OS ${numero} cadastrada automaticamente em Controle Ernani Veículos > Serviços Pendentes.`, 'success');

}

async function editar(id){

    const {data, error} = await supabaseClient
        .from('manutencao_historico')
        .select('*')
        .eq('id', id)
        .single();

    if(error){
        alert(error.message);
        return;
    }

    editandoId = id;

    document.getElementById('data').value = data.data ?? '';
    document.getElementById('local').value = data.local ?? '';
    document.getElementById('servico').value = data.servico ?? '';
    document.getElementById('km').value = data.km ?? '';
    document.getElementById('valor').value = data.valor ?? '';
    document.getElementById('formaPagamento').value = data.forma_pagamento ?? '';
    document.getElementById('observacao').value = data.observacao ?? '';
    document.getElementById('trocaOleoKm').value = data.troca_oleo_km ?? '';
    document.getElementById('trocaCorreiaKm').value = data.troca_correia_km ?? '';
    document.getElementById('reembolso').value = data.reembolso ?? '';
    document.getElementById('aCobrar').checked = data.a_cobrar === true;

    document.getElementById('btnSalvar').textContent = 'Atualizar';
    document.getElementById('btnCancelar').classList.remove('d-none');

    atualizarDicaErnani();

    document.getElementById('data').focus();

}

function cancelarEdicao(){

    editandoId = null;

    document.getElementById('data').value = '';
    document.getElementById('local').value = '';
    document.getElementById('servico').value = '';
    document.getElementById('km').value = '';
    document.getElementById('valor').value = '';
    document.getElementById('formaPagamento').value = '';
    document.getElementById('observacao').value = '';
    document.getElementById('trocaOleoKm').value = '';
    document.getElementById('trocaCorreiaKm').value = '';
    document.getElementById('reembolso').value = '';
    document.getElementById('aCobrar').checked = true;

    document.getElementById('btnSalvar').textContent = 'Incluir Serviço';
    document.getElementById('btnCancelar').classList.add('d-none');

    atualizarDicaErnani();

}

// Exclusão exige a senha "0777" digitada na hora, além da confirmação -
// evita apagar um lançamento sem querer ao clicar no ícone de lixeira.
async function excluir(id){

    const senha = prompt(`Para excluir o lançamento de manutenção #${id}, digite a senha de confirmação:`);

    if(senha === null){
        return;
    }

    if(senha !== '0777'){
        alert('Senha incorreta. Exclusão cancelada.');
        return;
    }

    if(!confirm(`Confirma a exclusão deste lançamento de manutenção #${id}? Essa ação não pode ser desfeita.`)){
        return;
    }

    const {error} = await supabaseClient
        .from('manutencao_historico')
        .delete()
        .eq('id', id);

    if(error){
        alert(error.message);
        return;
    }

    if(editandoId === id){
        cancelarEdicao();
    }

    carregarHistorico();
    carregarACobrar();

}

// Após inserir um novo lançamento de manutenção com KM informado, verifica
// se esse KM já passou de 9000km em relação à última troca de óleo
// (troca_oleo_km) já registrada para o veículo. Se sim, o veículo precisa
// de manutenção: criamos automaticamente uma atividade "AGENDAR OFICINA"
// pendente na tabela atividades, vinculada ao veículo e ao condutor atual.
async function verificarNecessidadeManutencao(veiculoId, kmAtual, idInserido){

    if(!kmAtual){
        return;
    }

    // Maior troca_oleo_km já registrada para o veículo, excluindo o
    // lançamento que acabou de ser inserido (para não comparar uma troca
    // de óleo feita agora contra o próprio KM atual).
    const {data: historico, error: erroHistorico} = await supabaseClient
        .from('manutencao_historico')
        .select('troca_oleo_km')
        .eq('veiculo_id', veiculoId)
        .not('troca_oleo_km', 'is', null)
        .neq('id', idInserido)
        .order('troca_oleo_km', {ascending: false})
        .limit(1);

    if(erroHistorico || !historico || !historico.length){
        return;
    }

    const ultimaTrocaOleoKm = historico[0].troca_oleo_km;

    if((kmAtual - ultimaTrocaOleoKm) <= 9000){
        return;
    }

    // Evita duplicar: se já existe uma atividade "AGENDAR OFICINA" pendente
    // para este veículo com a mesma observacao (TROCA DE OLEO), não cria
    // outra a cada novo lançamento. A checagem é por observacao (não só
    // tipo_atividade) para não bloquear o alerta de correia dentada.
    const {data: pendentes} = await supabaseClient
        .from('atividades')
        .select('id')
        .eq('veiculo_id', veiculoId)
        .eq('tipo_atividade', 'AGENDAR OFICINA')
        .eq('status', 'Pendente')
        .eq('observacao', 'TROCA DE OLEO')
        .limit(1);

    if(pendentes && pendentes.length){
        return;
    }

    // Condutor atual do veículo: registro em condutores sem data_fim
    // preenchida (o mais recente pela data_inicio, caso haja mais de um).
    const {data: condutorAtual} = await supabaseClient
        .from('condutores')
        .select('id')
        .eq('veiculo_id', veiculoId)
        .is('data_fim', null)
        .order('data_inicio', {ascending: false})
        .limit(1);

    const condutorId = (condutorAtual && condutorAtual.length) ? condutorAtual[0].id : null;

    const hoje = new Date().toISOString().slice(0, 10);

    const {error: erroAtividade} = await supabaseClient
        .from('atividades')
        .insert({
            veiculo_id: Number(veiculoId),
            condutor_id: condutorId,
            tipo_atividade: 'AGENDAR OFICINA',
            data_previsao: hoje,
            status: 'Pendente',
            km: kmAtual,
            observacao: 'TROCA DE OLEO'
        });

    if(erroAtividade){
        alert('Este veículo precisa de manutenção (mais de 9.000km desde a última troca de óleo), mas houve um erro ao criar a atividade automática: ' + erroAtividade.message);
        return;
    }

    alert('Atenção: este veículo já rodou mais de 9.000km desde a última troca de óleo. Uma atividade "AGENDAR OFICINA" foi criada automaticamente na tela de Atividades.');

}

// Após inserir um novo lançamento de manutenção com KM informado, verifica
// se esse KM já passou de 50000km em relação à última troca de correia
// dentada (troca_correia_km) já registrada para o veículo. Se sim, o
// veículo precisa de manutenção: criamos automaticamente uma atividade
// "AGENDAR OFICINA" pendente na tabela atividades, vinculada ao veículo e
// ao condutor atual. Mesmo padrão de verificarNecessidadeManutencao (óleo),
// mas com o limite e a observacao específicos da correia dentada.
async function verificarNecessidadeManutencaoCorreia(veiculoId, kmAtual, idInserido){

    if(!kmAtual){
        return;
    }

    // Maior troca_correia_km já registrada para o veículo, excluindo o
    // lançamento que acabou de ser inserido (para não comparar uma troca
    // de correia feita agora contra o próprio KM atual).
    const {data: historico, error: erroHistorico} = await supabaseClient
        .from('manutencao_historico')
        .select('troca_correia_km')
        .eq('veiculo_id', veiculoId)
        .not('troca_correia_km', 'is', null)
        .neq('id', idInserido)
        .order('troca_correia_km', {ascending: false})
        .limit(1);

    if(erroHistorico || !historico || !historico.length){
        return;
    }

    const ultimaTrocaCorreiaKm = historico[0].troca_correia_km;

    if((kmAtual - ultimaTrocaCorreiaKm) <= 50000){
        return;
    }

    // Evita duplicar: se já existe uma atividade "AGENDAR OFICINA" pendente
    // para este veículo com a mesma observacao (TROCA DA CORREIA DENTADA),
    // não cria outra a cada novo lançamento.
    const {data: pendentes} = await supabaseClient
        .from('atividades')
        .select('id')
        .eq('veiculo_id', veiculoId)
        .eq('tipo_atividade', 'AGENDAR OFICINA')
        .eq('status', 'Pendente')
        .eq('observacao', 'TROCA DA CORREIA DENTADA')
        .limit(1);

    if(pendentes && pendentes.length){
        return;
    }

    // Condutor atual do veículo: registro em condutores sem data_fim
    // preenchida (o mais recente pela data_inicio, caso haja mais de um).
    const {data: condutorAtual} = await supabaseClient
        .from('condutores')
        .select('id')
        .eq('veiculo_id', veiculoId)
        .is('data_fim', null)
        .order('data_inicio', {ascending: false})
        .limit(1);

    const condutorId = (condutorAtual && condutorAtual.length) ? condutorAtual[0].id : null;

    const hoje = new Date().toISOString().slice(0, 10);

    const {error: erroAtividade} = await supabaseClient
        .from('atividades')
        .insert({
            veiculo_id: Number(veiculoId),
            condutor_id: condutorId,
            tipo_atividade: 'AGENDAR OFICINA',
            data_previsao: hoje,
            status: 'Pendente',
            km: kmAtual,
            observacao: 'TROCA DA CORREIA DENTADA'
        });

    if(erroAtividade){
        alert('Este veículo precisa de manutenção (mais de 50.000km desde a última troca de correia dentada), mas houve um erro ao criar a atividade automática: ' + erroAtividade.message);
        return;
    }

    alert('Atenção: este veículo já rodou mais de 50.000km desde a última troca de correia dentada. Uma atividade "AGENDAR OFICINA" foi criada automaticamente na tela de Atividades.');

}

async function salvar(){

    const veiculoId = document.getElementById('veiculoId').value;

    if(!veiculoId){
        alert('Selecione o veículo.');
        return;
    }

    const data_ = document.getElementById('data').value;
    const local = document.getElementById('local').value.trim();
    const servico = document.getElementById('servico').value.trim();
    const km = document.getElementById('km').value;
    const valor = document.getElementById('valor').value;
    const formaPagamento = document.getElementById('formaPagamento').value.trim();
    const observacao = document.getElementById('observacao').value.trim();
    const trocaOleoKm = document.getElementById('trocaOleoKm').value;
    const trocaCorreiaKm = document.getElementById('trocaCorreiaKm').value;
    const reembolso = document.getElementById('reembolso').value;
    const aCobrar = document.getElementById('aCobrar').checked;

    const dados = {
        veiculo_id: Number(veiculoId),
        data: data_ || null,
        local: local || null,
        servico: servico || null,
        km: km ? Number(km) : null,
        valor: valor !== '' ? Number(valor) : null,
        forma_pagamento: formaPagamento || null,
        observacao: observacao || null,
        troca_oleo_km: trocaOleoKm ? Number(trocaOleoKm) : null,
        troca_correia_km: trocaCorreiaKm ? Number(trocaCorreiaKm) : null,
        reembolso: reembolso !== '' ? Number(reembolso) : null,
        a_cobrar: aCobrar
    };

    let error;

    if(editandoId){

        if(!confirm('Confirma a atualização deste lançamento de manutenção?')){
            return;
        }

        ({error} = await supabaseClient
            .from('manutencao_historico')
            .update(dados)
            .eq('id', editandoId));

    } else {

        const resultado = await supabaseClient
            .from('manutencao_historico')
            .insert(dados)
            .select('id')
            .single();

        error = resultado.error;

        if(!error && dados.km && resultado.data){
            await verificarNecessidadeManutencao(dados.veiculo_id, dados.km, resultado.data.id);
            await verificarNecessidadeManutencaoCorreia(dados.veiculo_id, dados.km, resultado.data.id);
        }

        // Regra "Local = ERNANI": só ao incluir um serviço novo, nunca ao
        // editar um já existente (evita cadastrar a mesma OS duas vezes).
        if(!error && resultado.data && localEhErnani(dados.local)){
            await registrarOsErnaniAutomatica(dados, dados.veiculo_id);
        }

    }

    if(error){
        alert(error.message);
        return;
    }

    cancelarEdicao();

    carregarHistorico();
    carregarACobrar();

}

checarLogin();
