// Financeiro > Faturamento - seção "Veículos e Contratos".
// Concentra TODA a administração de contratos (substitui a antiga tela
// Cadastros > Contratos, que foi retirada do menu): criar, editar e encerrar
// contratos, vincular/desvincular veículos, valor mensal por veículo, dia de
// vencimento, datas, observação e situação Locado/Disponível - por veículo
// (ícone de edição) ou em vários veículos de uma vez (seleção múltipla).
//
// Não há tabelas novas - reaproveita a estrutura existente:
//  - contratos: cliente_id, data_inicial, data_final, dia_vencimento,
//    observacao e valor. "valor" é o TOTAL mensal do contrato e é sempre
//    recalculado como a soma dos veículos ativos nele (é esse valor que o
//    "Gerar faturamento do mês" usa).
//  - contratos_veiculos: um vínculo veículo x contrato, com valor mensal
//    próprio, data_inicio e data_fim. data_fim é EXCLUSIVA ("disponível a
//    partir de"): o vínculo está ativo enquanto data_fim estiver vazia ou
//    for maior que hoje. Desvincular, marcar como Disponível ou encerrar o
//    contrato NUNCA apaga a linha - só preenche data_fim, mantendo o
//    histórico.
//  - contratos.data_final segue a regra antiga do sistema: é o último dia do
//    contrato (vigente enquanto data_final >= hoje). Ao encerrar, os vínculos
//    recebem data_fim = data_final + 1 dia.

const VC = {
    veiculos: [],
    clientes: [],
    contratos: [],
    vinculos: [],
    selecionados: new Set(),
    editVeiculos: [],        // ids dos veículos no modal de edição de veículo(s)
    editContrato: null,      // id do contrato no modal de contrato (null = novo)
    contratoVeiculos: [],    // [{veiculo_id, valor, vinculo_id}] no modal de contrato
    encerrarContrato: null,
    salvando: false
};

// ---------------------------------------------------------------- utilitários

function vcHoje(){
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); // data LOCAL (não UTC)
    return d.toISOString().slice(0, 10);
}

function vcSomarDias(iso, dias){
    const d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + dias);
    return d.toISOString().slice(0, 10);
}

function vcMoeda(v){
    if(v === null || v === undefined || v === '' || isNaN(Number(v))) return '';
    return Number(v).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
}

function vcData(iso){
    return iso ? new Date(iso + 'T00:00:00').toLocaleDateString('pt-BR') : '';
}

function vcEsc(s){
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function vcEl(id){ return document.getElementById(id); }

function vcContrato(id){ return VC.contratos.find(c => c.id === Number(id)) || null; }

function vcVeiculo(id){ return VC.veiculos.find(v => v.id === Number(id)) || null; }

function vcDescVeiculo(v){
    if(!v) return '';
    const desc = [v.fabricante, v.modelo].filter(Boolean).join(' ');
    return desc ? `${v.placa} - ${desc}` : v.placa;
}

function vcDescContrato(c){
    if(!c) return '';
    return `#${c.id} - ${c.clientes?.nome || '(sem cliente)'}`;
}

function vcVinculoAtivo(cv, hoje){
    return !cv.data_fim || cv.data_fim > (hoje || vcHoje());
}

// Contrato aberto = ainda vigente (sem data final, ou data final >= hoje).
function vcContratoAberto(c, hoje){
    return !!c && (!c.data_final || c.data_final >= (hoje || vcHoje()));
}

// Vínculo atual do veículo: vínculo ativo num contrato ainda aberto. Se por
// algum motivo houver mais de um, fica com o do contrato mais recente.
function vcVinculoAtual(veiculoId){
    const hoje = vcHoje();
    const lista = VC.vinculos
        .filter(cv => cv.veiculo_id === Number(veiculoId) && vcVinculoAtivo(cv, hoje))
        .map(cv => ({cv, c: vcContrato(cv.contrato_id)}))
        .filter(x => vcContratoAberto(x.c, hoje))
        .sort((a, b) => b.c.id - a.c.id);
    return lista[0] || null;
}

function vcVinculosAtivosDoContrato(contratoId){
    const hoje = vcHoje();
    return VC.vinculos.filter(cv => cv.contrato_id === Number(contratoId) && vcVinculoAtivo(cv, hoje));
}

function vcErro(idCaixa, msg){
    const el = vcEl(idCaixa);
    if(!el) return;
    el.textContent = msg || '';
    el.classList.toggle('d-none', !msg);
}

function vcLancar(error, contexto){
    if(error) throw new Error(`${contexto}: ${error.message}`);
}

function vcModal(id){ return bootstrap.Modal.getOrCreateInstance(vcEl(id)); }

// ---------------------------------------------------------------- carga

async function vcCarregar(){

    const [rv, rc, rk, rl] = await Promise.all([
        supabaseClient.from('veiculos').select('id, placa, fabricante, modelo, status').order('placa'),
        supabaseClient.from('clientes').select('id, nome, cpf_cnpj').order('nome'),
        supabaseClient.from('contratos').select('id, cliente_id, data_inicial, data_final, dia_vencimento, valor, observacao, clientes(nome, cpf_cnpj)').order('id'),
        supabaseClient.from('contratos_veiculos').select('id, contrato_id, veiculo_id, valor, data_inicio, data_fim').order('id')
    ]);

    const erro = rv.error || rc.error || rk.error || rl.error;

    if(erro){
        vcEl('listaVeiculosFaturamento').innerHTML =
            `<tr><td colspan="10" class="text-danger">Erro ao carregar veículos e contratos: ${vcEsc(erro.message)}</td></tr>`;
        return;
    }

    VC.veiculos = rv.data || [];
    VC.clientes = rc.data || [];
    VC.contratos = rk.data || [];
    VC.vinculos = rl.data || [];

    // Remove da seleção veículos que não existem mais.
    VC.selecionados.forEach(id => { if(!vcVeiculo(id)) VC.selecionados.delete(id); });

    vcRenderizar();
    vcRenderizarContratos();

}

// Recarrega esta seção e também os combos de contrato do restante da página
// (lançamentos de faturamento, gerar faturamento do mês, nota de locação).
async function vcRecarregarTudo(){
    await vcCarregar();
    if(typeof carregarContratosDisponiveis === 'function') await carregarContratosDisponiveis();
}

// ---------------------------------------------------------------- tabela de veículos

function vcLinhasVeiculos(){
    return VC.veiculos.map(v => {
        const atual = vcVinculoAtual(v.id);
        return {v, atual, locado: !!atual};
    });
}

function vcRenderizar(){

    const filtroPlaca = (vcEl('filtroVeiculoPlaca')?.value || '').trim().toUpperCase();
    const filtroSituacao = vcEl('filtroVeiculoSituacao')?.value || '';

    const todas = vcLinhasVeiculos();
    let lista = todas;

    if(filtroPlaca){
        lista = lista.filter(l => (l.v.placa || '').toUpperCase().includes(filtroPlaca));
    }
    if(filtroSituacao === 'locado') lista = lista.filter(l => l.locado);
    if(filtroSituacao === 'disponivel') lista = lista.filter(l => !l.locado);

    let html = '';

    lista.forEach(({v, atual, locado}) => {

        const veiculoDesc = [v.fabricante, v.modelo].filter(Boolean).join(' ') || '-';
        const situacao = locado
            ? '<span class="badge bg-success">Locado</span>'
            : '<span class="badge bg-secondary">Disponível</span>';
        const c = atual?.c;
        const cliente = c?.clientes?.nome ?? '';
        const diaVenc = c?.dia_vencimento != null ? `Dia ${String(c.dia_vencimento).padStart(2, '0')}` : '';
        const inicio = vcData(c?.data_inicial);
        const contrato = c ? `#${c.id}` : '';
        let valor = '';
        if(atual){
            valor = atual.cv.valor != null
                ? vcMoeda(atual.cv.valor)
                : '<span class="text-warning small">sem valor</span>';
        }
        const marcado = VC.selecionados.has(v.id) ? 'checked' : '';

        html += `
        <tr>
            <td class="no-print"><input type="checkbox" class="form-check-input vc-check" data-id="${v.id}" ${marcado} onchange="vcAlternarSelecao(${v.id}, this.checked)" aria-label="Selecionar ${vcEsc(v.placa)}"></td>
            <td>${vcEsc(v.placa)}</td>
            <td>${vcEsc(veiculoDesc)}</td>
            <td>${situacao}</td>
            <td>${vcEsc(cliente)}</td>
            <td class="text-nowrap">${diaVenc}</td>
            <td class="text-nowrap">${inicio}</td>
            <td>${contrato}</td>
            <td class="text-nowrap">${valor}</td>
            <td class="no-print"><button class="btn btn-sm btn-outline-primary" title="Editar ${vcEsc(v.placa)}" onclick="vcAbrirEdicaoVeiculos([${v.id}])"><i class="bi bi-pencil-square"></i></button></td>
        </tr>`;

    });

    vcEl('listaVeiculosFaturamento').innerHTML =
        html || '<tr><td colspan="10" class="text-muted">Nenhum veículo encontrado.</td></tr>';

    // Indicadores (sempre sobre a frota inteira, não só a lista filtrada).
    const locados = todas.filter(l => l.locado);
    vcEl('cardTotalVeiculos').textContent = todas.length;
    vcEl('cardVeiculosLocados').textContent = locados.length;
    vcEl('cardVeiculosDisponiveis').textContent = todas.length - locados.length;
    vcEl('cardValorFaturar').textContent =
        vcMoeda(locados.reduce((s, l) => s + (Number(l.atual.cv.valor) || 0), 0)) || 'R$ 0,00';

    // Checkbox "selecionar todos" reflete os veículos visíveis.
    const chkTodos = vcEl('vcSelecionarTodos');
    if(chkTodos){
        const visiveis = lista.map(l => l.v.id);
        const marcados = visiveis.filter(id => VC.selecionados.has(id)).length;
        chkTodos.checked = visiveis.length > 0 && marcados === visiveis.length;
        chkTodos.indeterminate = marcados > 0 && marcados < visiveis.length;
    }

    vcAtualizarBarraSelecao();

}

// Mantém o nome antigo usado pelos filtros e por outras partes da página.
function renderizarVeiculosFaturamento(){ vcRenderizar(); }
function carregarVeiculosFaturamento(){ return vcCarregar(); }

function vcAlternarSelecao(id, marcado){
    if(marcado) VC.selecionados.add(id); else VC.selecionados.delete(id);
    vcRenderizar();
}

function vcSelecionarTodosVisiveis(marcado){
    document.querySelectorAll('#listaVeiculosFaturamento .vc-check').forEach(chk => {
        const id = Number(chk.dataset.id);
        if(marcado) VC.selecionados.add(id); else VC.selecionados.delete(id);
    });
    vcRenderizar();
}

function vcLimparSelecao(){
    VC.selecionados.clear();
    vcRenderizar();
}

function vcAtualizarBarraSelecao(){
    const barra = vcEl('vcBarraSelecao');
    if(!barra) return;
    const n = VC.selecionados.size;
    barra.classList.toggle('d-none', n === 0);
    vcEl('vcQtdSelecionados').textContent = n === 1 ? '1 veículo selecionado' : `${n} veículos selecionados`;
}

function vcEditarSelecionados(situacao){
    if(VC.selecionados.size === 0) return;
    vcAbrirEdicaoVeiculos([...VC.selecionados], situacao);
}

// ---------------------------------------------------------------- modal: editar veículo(s)

function vcOpcoesClientes(selecionado){
    let html = '<option value="">Selecione o cliente...</option>';
    VC.clientes.forEach(c => {
        const rotulo = c.cpf_cnpj ? `${c.nome} - ${c.cpf_cnpj}` : c.nome;
        html += `<option value="${c.id}" ${Number(selecionado) === c.id ? 'selected' : ''}>${vcEsc(rotulo)}</option>`;
    });
    return html;
}

function vcAbrirEdicaoVeiculos(ids, situacaoForcada){

    VC.editVeiculos = ids.map(Number).filter(id => vcVeiculo(id));
    if(VC.editVeiculos.length === 0) return;

    vcErro('mvErro', '');

    const veiculos = VC.editVeiculos.map(vcVeiculo);
    const atuais = VC.editVeiculos.map(vcVinculoAtual);
    const unico = VC.editVeiculos.length === 1;

    vcEl('mvTitulo').textContent = unico
        ? `Editar veículo ${veiculos[0].placa}`
        : `Editar ${veiculos.length} veículos selecionados`;

    vcEl('mvLista').innerHTML = veiculos
        .map((v, i) => `<span class="badge ${atuais[i] ? 'bg-success' : 'bg-secondary'} me-1 mb-1">${vcEsc(vcDescVeiculo(v))}${atuais[i] ? ' · #' + atuais[i].c.id : ''}</span>`)
        .join('');

    // Situação inicial: a forçada (botão "Marcar como Disponível"), senão a
    // atual quando todos estão iguais, senão Locado.
    const todosLocados = atuais.every(Boolean);
    const todosDisponiveis = atuais.every(a => !a);
    const situacao = situacaoForcada || (todosDisponiveis ? 'disponivel' : 'locado');
    vcEl('mvSituacaoLocado').checked = situacao === 'locado';
    vcEl('mvSituacaoDisponivel').checked = situacao === 'disponivel';

    vcEl('mvDataFim').value = vcHoje();

    // Contrato pré-selecionado: o atual, se todos os veículos estão no mesmo.
    const contratosAtuais = [...new Set(atuais.filter(Boolean).map(a => a.c.id))];
    const contratoPadrao = (todosLocados && contratosAtuais.length === 1) ? contratosAtuais[0] : '';

    let opcoes = '<option value="">Selecione o contrato...</option><option value="novo">+ Novo contrato</option>';
    VC.contratos.filter(c => vcContratoAberto(c)).forEach(c => {
        const qtd = vcVinculosAtivosDoContrato(c.id).length;
        opcoes += `<option value="${c.id}">${vcEsc(vcDescContrato(c))} (${qtd} veíc.)</option>`;
    });
    vcEl('mvContrato').innerHTML = opcoes;
    vcEl('mvContrato').value = contratoPadrao ? String(contratoPadrao) : '';

    // Valor: no modo individual vem preenchido; em lote, vazio = manter.
    if(unico){
        vcEl('mvValor').value = atuais[0]?.cv.valor ?? '';
        vcEl('mvValor').placeholder = 'Valor mensal deste veículo';
        vcEl('mvValorAjuda').textContent = 'Valor mensal cobrado por este veículo. O total do contrato é recalculado automaticamente.';
    } else {
        vcEl('mvValor').value = '';
        vcEl('mvValor').placeholder = 'Deixe vazio para manter o valor de cada veículo';
        vcEl('mvValorAjuda').textContent = 'Se preenchido, aplica o mesmo valor mensal a todos os veículos selecionados. O total de cada contrato é recalculado automaticamente.';
    }

    vcPreencherDadosContratoNoModal();
    vcRenderizarHistoricoVeiculo();
    vcAtualizarBlocosSituacao();

    vcModal('modalVeiculos').show();

}

function vcAtualizarBlocosSituacao(){
    const locado = vcEl('mvSituacaoLocado').checked;
    vcEl('mvBlocoLocado').classList.toggle('d-none', !locado);
    vcEl('mvBlocoDisponivel').classList.toggle('d-none', locado);
    const comVinculo = VC.editVeiculos.filter(id => vcVinculoAtual(id)).length;
    vcEl('mvResumoDisponivel').textContent = comVinculo === 0
        ? 'Nenhum dos veículos selecionados está em contrato no momento.'
        : `${comVinculo} vínculo(s) ativo(s) será(ão) encerrado(s). O histórico do contrato é mantido e o total do contrato é recalculado.`;
}

// Preenche "Dados do contrato" a partir do contrato escolhido no combo.
function vcPreencherDadosContratoNoModal(){

    const valor = vcEl('mvContrato').value;
    const bloco = vcEl('mvBlocoContratoDados');
    bloco.classList.toggle('d-none', !valor);
    if(!valor) return;

    if(valor === 'novo'){
        vcEl('mvCliente').innerHTML = vcOpcoesClientes('');
        vcEl('mvDataInicial').value = vcHoje();
        vcEl('mvDataFinal').value = '';
        vcEl('mvDiaVenc').value = '';
        vcEl('mvObs').value = '';
        vcEl('mvAvisoContrato').textContent = 'Um novo contrato será criado com os veículos selecionados.';
        return;
    }

    const c = vcContrato(valor);
    vcEl('mvCliente').innerHTML = vcOpcoesClientes(c?.cliente_id);
    vcEl('mvDataInicial').value = c?.data_inicial ?? '';
    vcEl('mvDataFinal').value = c?.data_final ?? '';
    vcEl('mvDiaVenc').value = c?.dia_vencimento ?? '';
    vcEl('mvObs').value = c?.observacao ?? '';
    const qtd = vcVinculosAtivosDoContrato(valor).length;
    vcEl('mvAvisoContrato').textContent =
        `Atenção: estes dados pertencem ao contrato #${c.id} e valem para todos os ${qtd} veículo(s) dele.`;

}

function vcRenderizarHistoricoVeiculo(){
    const caixa = vcEl('mvHistorico');
    if(VC.editVeiculos.length !== 1){
        caixa.innerHTML = '';
        caixa.classList.add('d-none');
        return;
    }
    const id = VC.editVeiculos[0];
    const hoje = vcHoje();
    const historico = VC.vinculos
        .filter(cv => cv.veiculo_id === id)
        .sort((a, b) => (b.data_inicio || '').localeCompare(a.data_inicio || '') || b.id - a.id);
    if(historico.length === 0){
        caixa.innerHTML = '<div class="small text-muted">Este veículo ainda não teve nenhum contrato.</div>';
    } else {
        caixa.innerHTML = '<div class="small fw-semibold mb-1">Histórico de contratos deste veículo</div><ul class="small mb-0 ps-3">' +
            historico.map(cv => {
                const c = vcContrato(cv.contrato_id);
                const ativo = vcVinculoAtivo(cv, hoje) && vcContratoAberto(c, hoje);
                const periodo = `${vcData(cv.data_inicio) || '?'} até ${cv.data_fim ? vcData(vcSomarDias(cv.data_fim, -1)) : 'hoje'}`;
                return `<li>${vcEsc(vcDescContrato(c))} - ${periodo} - ${vcMoeda(cv.valor) || 'sem valor'}${ativo ? ' <span class="badge bg-success">atual</span>' : ''}</li>`;
            }).join('') + '</ul>';
    }
    caixa.classList.remove('d-none');
}

function vcLerDadosContrato(prefixo){
    const clienteId = vcEl(prefixo + 'Cliente').value;
    const dataInicial = vcEl(prefixo + 'DataInicial').value || null;
    const dataFinal = vcEl(prefixo + 'DataFinal').value || null;
    const diaStr = vcEl(prefixo + 'DiaVenc').value;
    const obs = vcEl(prefixo + 'Obs').value.trim();

    if(!clienteId) throw new Error('Selecione o cliente (empresa responsável pela locação).');
    const dia = diaStr === '' ? null : Number(diaStr);
    if(dia !== null && (!Number.isInteger(dia) || dia < 1 || dia > 31)) throw new Error('Dia de vencimento deve ser um número entre 1 e 31.');
    if(dataInicial && dataFinal && dataFinal < dataInicial) throw new Error('A data final não pode ser anterior à data inicial.');

    return {
        cliente_id: Number(clienteId),
        data_inicial: dataInicial,
        data_final: dataFinal,
        dia_vencimento: dia,
        observacao: obs || null
    };
}

function vcLerValor(idCampo){
    const str = vcEl(idCampo).value;
    if(str === '' || str === null) return undefined;
    const n = Number(str);
    if(isNaN(n) || n < 0) throw new Error('Valor mensal inválido.');
    return Math.round(n * 100) / 100;
}

async function vcCriarContrato(dados){
    const {data, error} = await supabaseClient
        .from('contratos')
        .insert({...dados, valor: 0})
        .select('id')
        .single();
    vcLancar(error, 'Erro ao criar contrato');
    return data.id;
}

async function vcAtualizarContrato(id, dados){
    const {error} = await supabaseClient.from('contratos').update(dados).eq('id', id);
    vcLancar(error, `Erro ao atualizar contrato #${id}`);
    // Se o contrato ganhou uma data final, os vínculos ativos acompanham
    // (terminam no dia seguinte ao último dia do contrato).
    if(dados.data_final) await vcLimitarVinculosAoFimDoContrato(id, dados.data_final);
}

async function vcLimitarVinculosAoFimDoContrato(contratoId, dataFinal){
    const fimVinculo = vcSomarDias(dataFinal, 1);
    let r = await supabaseClient.from('contratos_veiculos')
        .update({data_fim: fimVinculo}).eq('contrato_id', contratoId).is('data_fim', null);
    vcLancar(r.error, 'Erro ao ajustar vínculos do contrato');
    r = await supabaseClient.from('contratos_veiculos')
        .update({data_fim: fimVinculo}).eq('contrato_id', contratoId).gt('data_fim', fimVinculo);
    vcLancar(r.error, 'Erro ao ajustar vínculos do contrato');
}

async function vcEncerrarVinculo(vinculoId, dataFim){
    const {error} = await supabaseClient.from('contratos_veiculos').update({data_fim: dataFim}).eq('id', vinculoId);
    vcLancar(error, 'Erro ao encerrar vínculo');
}

async function vcCriarVinculo(contratoId, veiculoId, valor, dataInicio){
    const {error} = await supabaseClient.from('contratos_veiculos').insert({
        contrato_id: contratoId,
        veiculo_id: veiculoId,
        valor: valor ?? null,
        data_inicio: dataInicio
    });
    vcLancar(error, 'Erro ao vincular veículo');
}

// Recalcula contratos.valor = soma dos valores dos veículos ativos. Contrato
// já encerrado e sem veículos ativos mantém o último total (histórico).
async function vcRecalcularTotais(ids){
    const hoje = vcHoje();
    for(const id of [...new Set(ids.map(Number))]){
        const [rc, rl] = await Promise.all([
            supabaseClient.from('contratos').select('id, data_final').eq('id', id).single(),
            supabaseClient.from('contratos_veiculos').select('valor, data_fim').eq('contrato_id', id)
        ]);
        vcLancar(rc.error || rl.error, `Erro ao recalcular o contrato #${id}`);
        const ativos = (rl.data || []).filter(cv => vcVinculoAtivo(cv, hoje));
        if(ativos.length === 0 && !vcContratoAberto(rc.data, hoje)) continue;
        const total = Math.round(ativos.reduce((s, cv) => s + (Number(cv.valor) || 0), 0) * 100) / 100;
        const {error} = await supabaseClient.from('contratos').update({valor: total}).eq('id', id);
        vcLancar(error, `Erro ao gravar o total do contrato #${id}`);
    }
}

// Revalida no banco (cobre duas abas editando ao mesmo tempo) que nenhum dos
// veículos está ativo em outro contrato aberto.
async function vcVeiculosPresosEmOutroContrato(veiculoIds, contratoPermitido){
    if(veiculoIds.length === 0) return [];
    const hoje = vcHoje();
    const {data, error} = await supabaseClient
        .from('contratos_veiculos')
        .select('veiculo_id, contrato_id, data_fim, contratos(data_final)')
        .in('veiculo_id', veiculoIds);
    vcLancar(error, 'Erro ao validar veículos');
    return (data || []).filter(cv =>
        cv.contrato_id !== contratoPermitido &&
        vcVinculoAtivo(cv, hoje) &&
        (!cv.contratos?.data_final || cv.contratos.data_final >= hoje)
    );
}

async function vcSalvarVeiculos(){

    if(VC.salvando) return;
    VC.salvando = true;
    vcEl('mvBtnSalvar').disabled = true;
    vcErro('mvErro', '');

    const hoje = vcHoje();
    const afetados = new Set();

    try {

        if(vcEl('mvSituacaoDisponivel').checked){

            const dataFim = vcEl('mvDataFim').value || hoje;
            for(const id of VC.editVeiculos){
                const atual = vcVinculoAtual(id);
                if(!atual) continue;
                if(atual.cv.data_inicio && dataFim < atual.cv.data_inicio){
                    throw new Error(`A data informada é anterior ao início do vínculo de ${vcVeiculo(id).placa} (${vcData(atual.cv.data_inicio)}).`);
                }
                await vcEncerrarVinculo(atual.cv.id, dataFim);
                afetados.add(atual.c.id);
            }

        } else {

            const escolha = vcEl('mvContrato').value;
            if(!escolha) throw new Error('Selecione o contrato (ou "+ Novo contrato").');

            const dados = vcLerDadosContrato('mv');
            const valorNovo = vcLerValor('mvValor');

            let contratoId;
            let contratoNovo = false;

            if(escolha === 'novo'){
                contratoId = await vcCriarContrato(dados);
                contratoNovo = true;
            } else {
                contratoId = Number(escolha);
                const c = vcContrato(contratoId);
                const mudou = ['cliente_id', 'data_inicial', 'data_final', 'dia_vencimento', 'observacao']
                    .some(k => (c?.[k] ?? null) !== (dados[k] ?? null));
                if(mudou) await vcAtualizarContrato(contratoId, dados);
            }

            const inicioVinculo = contratoNovo
                ? (dados.data_inicial || hoje)
                : ((dados.data_inicial && dados.data_inicial > hoje) ? dados.data_inicial : hoje);

            for(const id of VC.editVeiculos){
                const atual = vcVinculoAtual(id);
                if(atual && atual.c.id === contratoId){
                    const valorAtual = atual.cv.valor === null ? null : Number(atual.cv.valor);
                    if(valorNovo !== undefined && valorAtual !== valorNovo){
                        const {error} = await supabaseClient.from('contratos_veiculos').update({valor: valorNovo}).eq('id', atual.cv.id);
                        vcLancar(error, 'Erro ao alterar valor do veículo');
                    }
                } else {
                    if(atual){
                        await vcEncerrarVinculo(atual.cv.id, hoje);
                        afetados.add(atual.c.id);
                    }
                    const valor = valorNovo !== undefined ? valorNovo : (atual ? atual.cv.valor : null);
                    await vcCriarVinculo(contratoId, id, valor, inicioVinculo);
                }
            }

            if(dados.data_final) await vcLimitarVinculosAoFimDoContrato(contratoId, dados.data_final);
            afetados.add(contratoId);

        }

        await vcRecalcularTotais([...afetados]);
        vcModal('modalVeiculos').hide();
        VC.selecionados.clear();

    } catch(e){
        vcErro('mvErro', e.message);
    } finally {
        VC.salvando = false;
        vcEl('mvBtnSalvar').disabled = false;
        await vcRecarregarTudo();
        if(VC.editVeiculos.length === 1) vcRenderizarHistoricoVeiculo();
    }

}

// ---------------------------------------------------------------- painel e modal de contratos

function vcAlternarPainelContratos(){
    vcEl('vcPainelContratos').classList.toggle('d-none');
}

function vcRenderizarContratos(){

    const corpo = vcEl('vcListaContratos');
    if(!corpo) return;

    const hoje = vcHoje();
    const mostrarEncerrados = vcEl('vcMostrarEncerrados')?.checked;

    const abertos = VC.contratos.filter(c => vcContratoAberto(c, hoje));
    vcEl('vcQtdContratos').textContent = abertos.length;

    const lista = VC.contratos
        .filter(c => mostrarEncerrados || vcContratoAberto(c, hoje))
        .sort((a, b) => Number(vcContratoAberto(b, hoje)) - Number(vcContratoAberto(a, hoje)) || a.id - b.id);

    let html = '';

    lista.forEach(c => {
        const aberto = vcContratoAberto(c, hoje);
        const ativos = vcVinculosAtivosDoContrato(c.id).filter(() => aberto);
        const placas = ativos.map(cv => vcVeiculo(cv.veiculo_id)?.placa).filter(Boolean).join(', ');
        const situacao = !aberto
            ? `<span class="badge bg-secondary">Encerrado em ${vcData(c.data_final)}</span>`
            : (c.data_final
                ? `<span class="badge bg-warning text-dark">Vigente até ${vcData(c.data_final)}</span>`
                : '<span class="badge bg-success">Vigente</span>');
        html += `
        <tr>
            <td>${c.id}</td>
            <td>${vcEsc(c.clientes?.nome ?? '')}</td>
            <td class="text-nowrap">${vcData(c.data_inicial)}</td>
            <td class="text-nowrap">${vcData(c.data_final)}</td>
            <td class="text-nowrap">${c.dia_vencimento != null ? 'Dia ' + String(c.dia_vencimento).padStart(2, '0') : ''}</td>
            <td><span class="fw-semibold">${ativos.length}</span>${placas ? `<div class="small text-muted">${vcEsc(placas)}</div>` : ''}</td>
            <td class="text-nowrap">${vcMoeda(c.valor)}</td>
            <td>${situacao}</td>
            <td class="small">${vcEsc(c.observacao ?? '')}</td>
            <td class="no-print">
                <div class="d-flex gap-1">
                    <button class="btn btn-sm btn-outline-primary" title="Editar contrato" onclick="vcAbrirContrato(${c.id})"><i class="bi bi-pencil-square"></i></button>
                    ${aberto ? `<button class="btn btn-sm btn-outline-danger" title="Encerrar contrato" onclick="vcAbrirEncerrar(${c.id})"><i class="bi bi-x-octagon"></i></button>` : ''}
                </div>
            </td>
        </tr>`;
    });

    corpo.innerHTML = html || '<tr><td colspan="10" class="text-muted">Nenhum contrato.</td></tr>';

}

function vcAbrirContrato(id){

    VC.editContrato = id ? Number(id) : null;
    vcErro('mcErro', '');

    const c = VC.editContrato ? vcContrato(VC.editContrato) : null;

    vcEl('mcTitulo').textContent = c ? `Editar contrato #${c.id}` : 'Novo contrato';
    vcEl('mcCliente').innerHTML = vcOpcoesClientes(c?.cliente_id);
    vcEl('mcDataInicial').value = c ? (c.data_inicial ?? '') : vcHoje();
    vcEl('mcDataFinal').value = c?.data_final ?? '';
    vcEl('mcDiaVenc').value = c?.dia_vencimento ?? '';
    vcEl('mcObs').value = c?.observacao ?? '';

    VC.contratoVeiculos = c && vcContratoAberto(c)
        ? vcVinculosAtivosDoContrato(c.id).map(cv => ({veiculo_id: cv.veiculo_id, valor: cv.valor, vinculo_id: cv.id}))
        : [];

    // Contrato novo a partir da seleção: já traz os veículos selecionados que
    // estão disponíveis.
    if(!c && VC.selecionados.size > 0){
        [...VC.selecionados].forEach(vid => {
            if(!vcVinculoAtual(vid)) VC.contratoVeiculos.push({veiculo_id: vid, valor: null, vinculo_id: null});
        });
    }

    vcEl('mcBlocoVeiculos').classList.toggle('d-none', !!c && !vcContratoAberto(c));

    vcRenderizarVeiculosDoContrato();
    vcModal('modalContrato').show();

}

function vcRenderizarVeiculosDoContrato(){

    const naLista = new Set(VC.contratoVeiculos.map(x => x.veiculo_id));

    let opcoes = '<option value="">Selecione um veículo...</option>';
    VC.veiculos.forEach(v => {
        if(naLista.has(v.id)) return;
        const atual = vcVinculoAtual(v.id);
        const preso = atual && atual.c.id !== VC.editContrato;
        opcoes += `<option value="${v.id}" ${preso ? 'disabled' : ''}>${vcEsc(vcDescVeiculo(v))}${preso ? ` (no contrato #${atual.c.id})` : ''}</option>`;
    });
    vcEl('mcVeiculoSelect').innerHTML = opcoes;

    if(VC.contratoVeiculos.length === 0){
        vcEl('mcLista').innerHTML = '<div class="text-muted small p-2">Nenhum veículo neste contrato.</div>';
    } else {
        vcEl('mcLista').innerHTML = VC.contratoVeiculos.map((item, i) => {
            const v = vcVeiculo(item.veiculo_id);
            return `
            <div class="d-flex align-items-center gap-2 border-bottom py-1 px-2">
                <span class="flex-grow-1">${vcEsc(vcDescVeiculo(v))}</span>
                <input type="number" step="0.01" min="0" class="form-control form-control-sm" style="max-width:150px"
                    placeholder="Valor mensal" value="${item.valor ?? ''}" oninput="vcAlterarValorNoContrato(${i}, this.value)">
                <button type="button" class="btn btn-sm btn-outline-danger" title="Retirar do contrato" onclick="vcRetirarDoContrato(${i})"><i class="bi bi-x-lg"></i></button>
            </div>`;
        }).join('');
    }

    vcAtualizarTotalContratoModal();

}

function vcAtualizarTotalContratoModal(){
    const total = VC.contratoVeiculos.reduce((s, x) => s + (Number(x.valor) || 0), 0);
    const semValor = VC.contratoVeiculos.filter(x => x.valor === null || x.valor === '' || x.valor === undefined).length;
    vcEl('mcTotal').innerHTML = `Total mensal do contrato: <strong>${vcMoeda(total) || 'R$ 0,00'}</strong> · ${VC.contratoVeiculos.length} veículo(s)` +
        (semValor ? ` · <span class="text-warning">${semValor} sem valor</span>` : '');
}

function vcAdicionarAoContrato(){
    const id = Number(vcEl('mcVeiculoSelect').value);
    if(!id) return;
    const ultimoValor = [...VC.contratoVeiculos].reverse().find(x => x.valor !== null && x.valor !== '')?.valor ?? null;
    VC.contratoVeiculos.push({veiculo_id: id, valor: ultimoValor, vinculo_id: null});
    vcRenderizarVeiculosDoContrato();
}

function vcRetirarDoContrato(indice){
    VC.contratoVeiculos.splice(indice, 1);
    vcRenderizarVeiculosDoContrato();
}

function vcAlterarValorNoContrato(indice, valor){
    VC.contratoVeiculos[indice].valor = valor === '' ? null : Number(valor);
    vcAtualizarTotalContratoModal();
}

async function vcSalvarContrato(){

    if(VC.salvando) return;
    VC.salvando = true;
    vcEl('mcBtnSalvar').disabled = true;
    vcErro('mcErro', '');

    const hoje = vcHoje();

    try {

        const dados = vcLerDadosContrato('mc');
        for(const item of VC.contratoVeiculos){
            if(item.valor !== null && item.valor !== undefined && (isNaN(Number(item.valor)) || Number(item.valor) < 0)){
                throw new Error(`Valor inválido para ${vcVeiculo(item.veiculo_id)?.placa}.`);
            }
        }

        const novos = VC.contratoVeiculos.filter(x => !x.vinculo_id).map(x => x.veiculo_id);
        const presos = await vcVeiculosPresosEmOutroContrato(novos, VC.editContrato);
        if(presos.length > 0){
            const placas = [...new Set(presos.map(p => vcVeiculo(p.veiculo_id)?.placa))].join(', ');
            throw new Error(`Não é possível salvar: ${placas} já está(ão) em outro contrato ativo. Retire-o(s) de lá primeiro (ou use o ícone de edição do veículo para trocar de contrato).`);
        }

        let contratoId = VC.editContrato;
        const contratoNovo = !contratoId;
        const contratoAtual = contratoId ? vcContrato(contratoId) : null;

        if(contratoNovo){
            contratoId = await vcCriarContrato(dados);
            VC.editContrato = contratoId;
        } else {
            const {error} = await supabaseClient.from('contratos').update(dados).eq('id', contratoId);
            vcLancar(error, `Erro ao atualizar contrato #${contratoId}`);
        }

        if(contratoNovo || vcContratoAberto(contratoAtual, hoje)){

            const ativos = contratoNovo ? [] : vcVinculosAtivosDoContrato(contratoId);
            const mantidos = new Set(VC.contratoVeiculos.filter(x => x.vinculo_id).map(x => x.vinculo_id));

            // Retirados: encerra o vínculo (sem apagar).
            for(const cv of ativos){
                if(!mantidos.has(cv.id)) await vcEncerrarVinculo(cv.id, hoje);
            }

            const inicioVinculo = contratoNovo
                ? (dados.data_inicial || hoje)
                : ((dados.data_inicial && dados.data_inicial > hoje) ? dados.data_inicial : hoje);

            for(const item of VC.contratoVeiculos){
                const valor = item.valor === '' || item.valor === undefined ? null : item.valor;
                if(item.vinculo_id){
                    const original = ativos.find(cv => cv.id === item.vinculo_id);
                    if(original && (original.valor === null ? null : Number(original.valor)) !== (valor === null ? null : Number(valor))){
                        const {error} = await supabaseClient.from('contratos_veiculos').update({valor}).eq('id', item.vinculo_id);
                        vcLancar(error, 'Erro ao alterar valor do veículo');
                    }
                } else {
                    await vcCriarVinculo(contratoId, item.veiculo_id, valor, inicioVinculo);
                }
            }

        }

        if(dados.data_final) await vcLimitarVinculosAoFimDoContrato(contratoId, dados.data_final);

        await vcRecalcularTotais([contratoId]);
        vcModal('modalContrato').hide();
        VC.selecionados.clear();

    } catch(e){
        vcErro('mcErro', e.message);
    } finally {
        VC.salvando = false;
        vcEl('mcBtnSalvar').disabled = false;
        await vcRecarregarTudo();
    }

}

// ---------------------------------------------------------------- encerrar contrato

function vcAbrirEncerrar(id){
    const c = vcContrato(id);
    if(!c) return;
    VC.encerrarContrato = c.id;
    vcErro('meErro', '');
    const qtd = vcVinculosAtivosDoContrato(c.id).length;
    vcEl('meResumo').textContent =
        `Contrato ${vcDescContrato(c)} - ${qtd} veículo(s) ativo(s), total ${vcMoeda(c.valor) || 'R$ 0,00'}/mês. ` +
        'Os veículos ficarão Disponíveis a partir do dia seguinte. Nada é apagado: o contrato, os veículos, os valores e os lançamentos de faturamento continuam no histórico.';
    vcEl('meData').value = vcHoje();
    vcModal('modalEncerrar').show();
}

async function vcConfirmarEncerrar(){

    if(VC.salvando) return;
    VC.salvando = true;
    vcEl('meBtnConfirmar').disabled = true;
    vcErro('meErro', '');

    try {
        const c = vcContrato(VC.encerrarContrato);
        const data = vcEl('meData').value;
        if(!data) throw new Error('Informe o último dia do contrato.');
        if(c.data_inicial && data < c.data_inicial) throw new Error('O último dia não pode ser anterior ao início do contrato.');
        const {error} = await supabaseClient.from('contratos').update({data_final: data}).eq('id', c.id);
        vcLancar(error, 'Erro ao encerrar contrato');
        await vcLimitarVinculosAoFimDoContrato(c.id, data);
        // O total (contratos.valor) é mantido como registro histórico.
        vcModal('modalEncerrar').hide();
    } catch(e){
        vcErro('meErro', e.message);
    } finally {
        VC.salvando = false;
        vcEl('meBtnConfirmar').disabled = false;
        await vcRecarregarTudo();
    }

}

// ---------------------------------------------------------------- inicialização

document.addEventListener('DOMContentLoaded', () => {
    vcEl('filtroVeiculoPlaca')?.addEventListener('input', vcRenderizar);
    vcEl('filtroVeiculoSituacao')?.addEventListener('change', vcRenderizar);
    vcEl('vcSelecionarTodos')?.addEventListener('change', e => vcSelecionarTodosVisiveis(e.target.checked));
    vcEl('vcMostrarEncerrados')?.addEventListener('change', vcRenderizarContratos);
    vcEl('mvSituacaoLocado')?.addEventListener('change', vcAtualizarBlocosSituacao);
    vcEl('mvSituacaoDisponivel')?.addEventListener('change', vcAtualizarBlocosSituacao);
    vcEl('mvContrato')?.addEventListener('change', vcPreencherDadosContratoNoModal);
});

vcCarregar();
