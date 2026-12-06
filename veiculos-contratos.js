// Financeiro > Faturamento - seção "Veículos e Contratos" (layout POR VEÍCULO).
// Concentra a administração das locações (a antiga tela Cadastros > Contratos
// foi retirada do menu). Pedido do Sérgio: nada de layout por contrato - cada
// linha é um veículo, editado ali mesmo na tabela (ícone de edição): situação
// Locado/Disponível, empresa (cliente), dia de vencimento, início e valor.
// Vários veículos podem ser alterados de uma vez (seleção múltipla) e a
// seleção pode ir direto para a Nota de Locação por placa.
//
// Não há tabelas novas - reaproveita a estrutura existente:
//  - contratos_veiculos: um vínculo veículo x contrato com valor mensal,
//    dia_vencimento, data_inicio e data_fim próprios. data_fim é EXCLUSIVA
//    ("disponível a partir de"): o vínculo está ativo enquanto data_fim
//    estiver vazia ou for maior que hoje. Marcar como Disponível ou trocar
//    de empresa NUNCA apaga a linha - só preenche data_fim (histórico).
//  - contratos: continua agrupando os veículos de uma empresa (é o que o
//    "Gerar faturamento do mês" usa). contratos.valor = soma dos veículos
//    ativos, sempre recalculado. Ao escolher uma empresa para um veículo, ele
//    entra no contrato aberto dessa empresa (ou num novo, criado na hora).
//  - dia de vencimento exibido = contratos_veiculos.dia_vencimento, ou o do
//    contrato quando o do veículo estiver vazio.
//  - Situação "Vendido" usa os campos que já existem no cadastro de Veículos
//    (veiculos.status = 'Vendido', comprador, data_venda). Marcar como
//    Vendido encerra a locação ativa (data_fim = data da venda, histórico
//    mantido); voltar para Locado/Disponível devolve status 'Ativo' e limpa
//    comprador/data da venda - igual à tela de Veículos.

const VC = {
    veiculos: [],
    clientes: [],
    contratos: [],
    vinculos: [],
    selecionados: new Set(),
    placasComNotaNoMes: new Set(), // placas com Nota de Locação lançada em Faturamento no mês atual
    editando: null,          // id do veículo em edição na linha
    editVeiculos: [],        // ids no modal de edição em conjunto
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
function vcCliente(id){ return VC.clientes.find(c => c.id === Number(id)) || null; }

function vcDescVeiculo(v){
    if(!v) return '';
    const desc = [v.fabricante, v.modelo].filter(Boolean).join(' ');
    return desc ? `${v.placa} - ${desc}` : v.placa;
}

function vcVinculoAtivo(cv, hoje){
    return !cv.data_fim || cv.data_fim > (hoje || vcHoje());
}

function vcContratoAberto(c, hoje){
    return !!c && (!c.data_final || c.data_final >= (hoje || vcHoje()));
}

// Vínculo atual do veículo: ativo e num contrato ainda aberto.
function vcVinculoAtual(veiculoId){
    const hoje = vcHoje();
    const lista = VC.vinculos
        .filter(cv => cv.veiculo_id === Number(veiculoId) && vcVinculoAtivo(cv, hoje))
        .map(cv => ({cv, c: vcContrato(cv.contrato_id)}))
        .filter(x => vcContratoAberto(x.c, hoje))
        .sort((a, b) => b.c.id - a.c.id);
    return lista[0] || null;
}

function vcDiaVencimento(atual){
    if(!atual) return null;
    return atual.cv.dia_vencimento ?? atual.c.dia_vencimento ?? null;
}

function vcFmtDia(d){ return d != null ? `Dia ${String(d).padStart(2, '0')}` : ''; }

// Coluna "Última Nota": número da última Nota de Locação gerada com o
// veículo (gravado em veiculos.ultima_nota_* por gerarNotaLocacao()), com a
// data de emissão e o mês de referência embaixo.
const VC_MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
// Alerta vermelho na placa (pedido 2026-12-04): veículo Locado sem Nota de
// Locação EMITIDA no mês atual (pela Última Nota do veículo ou por um
// lançamento de locação em Faturamento com a placa, datado neste mês).
function vcPlacaNorm(p){ return String(p || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); }

function vcSemNotaNoMes(v, locado, vendido){
    if(!locado || vendido) return false;
    const mes = vcHoje().slice(0, 7);
    if(v.ultima_nota_emissao && String(v.ultima_nota_emissao).slice(0, 7) === mes) return false;
    return !VC.placasComNotaNoMes.has(vcPlacaNorm(v.placa));
}

function vcMesAtualLabel(){
    const [a, m] = vcHoje().slice(0, 7).split('-').map(Number);
    return `${VC_MESES[m - 1]}/${a}`;
}

function vcFmtUltimaNota(v){
    if(!v?.ultima_nota_numero) return '';
    let detalhe = vcData(v.ultima_nota_emissao);
    if(v.ultima_nota_mes){
        const [a, m] = v.ultima_nota_mes.split('-').map(Number);
        if(a && m) detalhe += (detalhe ? ' · ' : '') + `ref. ${VC_MESES[m - 1]}/${a}`;
    }
    return `Nº ${vcEsc(v.ultima_nota_numero)}${detalhe ? `<div class="small text-muted">${detalhe}</div>` : ''}`;
}

// Chamado por gerarNotaLocacao() depois de abrir a nota: grava a nota em
// cada veículo dela e atualiza a tabela.
async function vcRegistrarUltimaNota(veiculoIds, numero, emissaoIso, mesRef){
    const ids = [...new Set((veiculoIds || []).map(Number).filter(Boolean))];
    if(ids.length === 0) return;
    const {error} = await supabaseClient
        .from('veiculos')
        .update({ultima_nota_numero: String(numero), ultima_nota_emissao: emissaoIso || null, ultima_nota_mes: mesRef || null})
        .in('id', ids);
    if(error) throw new Error(error.message);
    await vcCarregar();
}

function vcContratosAbertosDoCliente(clienteId){
    return VC.contratos.filter(c => c.cliente_id === Number(clienteId) && vcContratoAberto(c));
}

function vcQtdAtivos(contratoId){
    const hoje = vcHoje();
    return VC.vinculos.filter(cv => cv.contrato_id === contratoId && vcVinculoAtivo(cv, hoje)).length;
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

    const [rv, rc, rk, rl, rf] = await Promise.all([
        supabaseClient.from('veiculos').select('id, placa, fabricante, modelo, status, comprador, data_venda, ultima_nota_numero, ultima_nota_emissao, ultima_nota_mes').order('placa'),
        supabaseClient.from('clientes').select('id, nome, cpf_cnpj').order('nome'),
        supabaseClient.from('contratos').select('id, cliente_id, data_inicial, data_final, dia_vencimento, valor, clientes(nome, cpf_cnpj)').order('id'),
        supabaseClient.from('contratos_veiculos').select('id, contrato_id, veiculo_id, valor, dia_vencimento, data_inicio, data_fim').order('id'),
        supabaseClient.from('faturamento').select('placas, tipo_nota, data').gte('data', vcHoje().slice(0, 7) + '-01')
    ]);

    const erro = rv.error || rc.error || rk.error || rl.error;

    if(erro){
        vcEl('listaVeiculosFaturamento').innerHTML =
            `<tr><td colspan="11" class="text-danger">Erro ao carregar veículos e contratos: ${vcEsc(erro.message)}</td></tr>`;
        return;
    }

    VC.veiculos = rv.data || [];
    VC.clientes = rc.data || [];
    VC.contratos = rk.data || [];
    VC.vinculos = rl.data || [];

    // Notas de Locação do mês atual lançadas em Faturamento (para o alerta
    // vermelho na placa). Se a consulta falhar, vale só veiculos.ultima_nota_*.
    VC.placasComNotaNoMes = new Set();
    (rf.error ? [] : rf.data || [])
        .filter(f => (f.tipo_nota || 'locacao') === 'locacao')
        .forEach(f => String(f.placas || '').split(',').map(p => vcPlacaNorm(p)).filter(Boolean)
            .forEach(p => VC.placasComNotaNoMes.add(p)));

    VC.selecionados.forEach(id => { if(!vcVeiculo(id)) VC.selecionados.delete(id); });

    vcRenderizar();
    vcPreencherPlacasNota();

}

// Recarrega esta seção e os combos de contrato do resto da página
// (lançamentos, gerar faturamento do mês, nota de locação).
async function vcRecarregarTudo(){
    await vcCarregar();
    if(typeof carregarContratosDisponiveis === 'function') await carregarContratosDisponiveis();
}

// ---------------------------------------------------------------- tabela

function vcVendido(v){ return v?.status === 'Vendido'; }

// situacao: 'vendido' (cadastro de Veículos), senão 'locado' (vínculo ativo)
// ou 'disponivel'.
function vcLinhas(){
    return VC.veiculos.map(v => {
        const vendido = vcVendido(v);
        const atual = vendido ? null : vcVinculoAtual(v.id);
        return {v, atual, locado: !!atual, vendido, situacao: vendido ? 'vendido' : (atual ? 'locado' : 'disponivel')};
    });
}

function vcOpcoesClientes(selecionado){
    let html = '<option value="">Empresa...</option>';
    VC.clientes.forEach(c => {
        html += `<option value="${c.id}" ${Number(selecionado) === c.id ? 'selected' : ''}>${vcEsc(c.nome)}</option>`;
    });
    return html;
}

// Opções de contrato para a empresa escolhida: os contratos abertos dela e
// "Novo contrato". Com um só contrato aberto, ele já vem selecionado.
function vcOpcoesContratos(clienteId, selecionado){
    if(!clienteId) return '<option value="">-</option>';
    const abertos = vcContratosAbertosDoCliente(clienteId);
    let escolha = selecionado && abertos.some(c => c.id === Number(selecionado)) ? Number(selecionado) : null;
    if(!escolha && abertos.length === 1) escolha = abertos[0].id;
    if(!escolha && abertos.length === 0) escolha = 'novo';
    let html = abertos.length > 1 && !escolha ? '<option value="">Escolha...</option>' : '';
    abertos.forEach(c => {
        html += `<option value="${c.id}" ${escolha === c.id ? 'selected' : ''}>#${c.id} (${vcQtdAtivos(c.id)} veíc.)</option>`;
    });
    html += `<option value="novo" ${escolha === 'novo' ? 'selected' : ''}>+ Novo</option>`;
    return html;
}

function vcLinhaLeitura({v, atual, locado, vendido}){
    const veiculoDesc = [v.fabricante, v.modelo].filter(Boolean).join(' ') || '-';
    const situacao = vendido
        ? '<span class="badge bg-danger">Vendido</span>'
        : (locado
            ? '<span class="badge bg-success">Locado</span>'
            : '<span class="badge bg-secondary">Disponível</span>');
    const infoVenda = vendido && (v.comprador || v.data_venda)
        ? `<span class="small text-muted">Vendido${v.comprador ? ' para ' + vcEsc(v.comprador) : ''}${v.data_venda ? ' em ' + vcData(v.data_venda) : ''}</span>`
        : '';
    const c = atual?.c;
    let valor = '';
    if(atual){
        valor = atual.cv.valor != null ? vcMoeda(atual.cv.valor) : '<span class="text-warning small">sem valor</span>';
    }
    const marcado = VC.selecionados.has(v.id) ? 'checked' : '';
    return `
        <tr>
            <td class="no-print"><input type="checkbox" class="form-check-input vc-check" data-id="${v.id}" ${marcado} onchange="vcAlternarSelecao(${v.id}, this.checked)" aria-label="Selecionar ${vcEsc(v.placa)}"></td>
            <td class="text-nowrap">${vcSemNotaNoMes(v, locado, vendido)
                ? `<span class="text-danger fw-bold" title="Sem nota de locação emitida em ${vcMesAtualLabel()}"><i class="bi bi-exclamation-triangle-fill"></i> ${vcEsc(v.placa)}</span>`
                : vcEsc(v.placa)}</td>
            <td>${vcEsc(veiculoDesc)}</td>
            <td>${situacao}</td>
            <td>${c ? vcEsc(c.clientes?.nome ?? '') : infoVenda}</td>
            <td class="text-nowrap">${vcFmtUltimaNota(v)}</td>
            <td class="text-nowrap">${vcFmtDia(vcDiaVencimento(atual))}</td>
            <td class="text-nowrap">${vcData(atual?.cv.data_inicio || c?.data_inicial)}</td>
            <td>${c ? '#' + c.id : ''}</td>
            <td class="text-nowrap">${valor}</td>
            <td class="no-print text-nowrap">
                <button class="btn btn-sm btn-outline-primary" title="Editar ${vcEsc(v.placa)}" onclick="vcEditarLinha(${v.id})"><i class="bi bi-pencil-square"></i></button>
                ${vendido ? '' : `<button class="btn btn-sm btn-outline-secondary" title="Nota de Serviço - ${vcEsc(v.placa)}" onclick="nsAbrir(${v.id})"><i class="bi bi-tools"></i></button>`}
            </td>
        </tr>`;
}

function vcLinhaEdicao({v, atual, situacao}){
    const veiculoDesc = [v.fabricante, v.modelo].filter(Boolean).join(' ') || '-';
    const clienteId = atual?.c.cliente_id ?? '';
    return `
        <tr class="table-warning" id="vcLinhaEdicao">
            <td class="no-print"></td>
            <td class="fw-semibold">${vcEsc(v.placa)}</td>
            <td>${vcEsc(veiculoDesc)}</td>
            <td>
                <select id="leSituacao" class="form-select form-select-sm" style="min-width:120px" onchange="vcAtualizarLinhaEdicao()">
                    <option value="locado" ${situacao === 'locado' ? 'selected' : ''}>Locado</option>
                    <option value="disponivel" ${situacao === 'disponivel' ? 'selected' : ''}>Disponível</option>
                    <option value="vendido" ${situacao === 'vendido' ? 'selected' : ''}>Vendido</option>
                </select>
            </td>
            <td class="le-locado"><select id="leCliente" class="form-select form-select-sm" style="min-width:200px" onchange="vcAtualizarContratosLinha()">${vcOpcoesClientes(clienteId)}</select></td>
            <td class="text-nowrap">${vcFmtUltimaNota(v)}</td>
            <td class="le-locado"><input id="leDia" type="number" min="1" max="31" step="1" class="form-control form-control-sm" style="width:80px" placeholder="Dia" value="${vcDiaVencimento(atual) ?? ''}"></td>
            <td>
                <input id="leInicio" type="date" class="form-control form-control-sm le-locado" value="${atual?.cv.data_inicio ?? vcHoje()}" title="Início da locação deste veículo">
                <div class="le-disponivel d-none">
                    <label class="small text-muted mb-0" for="leDataFim">Disponível a partir de</label>
                    <input id="leDataFim" type="date" class="form-control form-control-sm" value="${vcHoje()}">
                </div>
                <div class="le-vendido d-none">
                    <label class="small text-muted mb-0" for="leDataVenda">Data da venda</label>
                    <input id="leDataVenda" type="date" class="form-control form-control-sm" value="${v.data_venda ?? vcHoje()}">
                    <label class="small text-muted mb-0 mt-1" for="leComprador">Comprador</label>
                    <input id="leComprador" type="text" class="form-control form-control-sm" style="min-width:160px" placeholder="Comprador" value="${vcEsc(v.comprador ?? '')}">
                </div>
            </td>
            <td class="le-locado"><select id="leContrato" class="form-select form-select-sm" style="min-width:110px" title="Contrato da empresa onde o veículo fica">${vcOpcoesContratos(clienteId, atual?.c.id)}</select></td>
            <td class="le-locado"><input id="leValor" type="number" step="0.01" min="0" class="form-control form-control-sm" style="width:120px" placeholder="Valor" value="${atual?.cv.valor ?? ''}"></td>
            <td class="no-print text-nowrap">
                <button class="btn btn-sm btn-success" id="leBtnSalvar" title="Salvar" onclick="vcSalvarLinha()"><i class="bi bi-check-lg"></i></button>
                <button class="btn btn-sm btn-outline-secondary" title="Cancelar" onclick="vcCancelarLinha()"><i class="bi bi-x-lg"></i></button>
            </td>
        </tr>
        <tr id="vcLinhaEdicaoErro" class="d-none"><td colspan="11"><div id="leErro" class="alert alert-danger py-1 px-2 mb-0 small"></div></td></tr>`;
}

function vcRenderizar(){

    const filtroPlaca = (vcEl('filtroVeiculoPlaca')?.value || '').trim().toUpperCase();
    const filtroSituacao = vcEl('filtroVeiculoSituacao')?.value || '';

    const todas = vcLinhas();
    let lista = todas;

    if(filtroPlaca) lista = lista.filter(l => (l.v.placa || '').toUpperCase().includes(filtroPlaca));
    // Vendidos saem da lista de faturamento (pedido do Sérgio); só aparecem
    // no filtro "Somente Vendidos", onde dá para conferir ou desfazer a venda.
    lista = filtroSituacao
        ? lista.filter(l => l.situacao === filtroSituacao)
        : lista.filter(l => !l.vendido);

    // A linha em edição continua visível mesmo que um filtro a esconderia.
    if(VC.editando && !lista.some(l => l.v.id === VC.editando)){
        const l = todas.find(x => x.v.id === VC.editando);
        if(l) lista = [l, ...lista]; else VC.editando = null;
    }

    const html = lista.map(l => l.v.id === VC.editando ? vcLinhaEdicao(l) : vcLinhaLeitura(l)).join('');

    vcEl('listaVeiculosFaturamento').innerHTML =
        html || '<tr><td colspan="11" class="text-muted">Nenhum veículo encontrado.</td></tr>';

    if(VC.editando) vcAtualizarLinhaEdicao();

    const locados = todas.filter(l => l.locado);
    const vendidos = todas.filter(l => l.vendido).length;
    vcEl('cardTotalVeiculos').textContent = todas.length - vendidos;
    vcEl('cardVeiculosLocados').textContent = locados.length;
    vcEl('cardVeiculosDisponiveis').textContent = todas.filter(l => l.situacao === 'disponivel').length;
    if(vcEl('cardVeiculosVendidos')) vcEl('cardVeiculosVendidos').textContent = vendidos ? `${vendidos} vendido(s) fora da lista` : '';
    vcEl('cardValorFaturar').textContent =
        vcMoeda(locados.reduce((s, l) => s + (Number(l.atual.cv.valor) || 0), 0)) || 'R$ 0,00';

    const chkTodos = vcEl('vcSelecionarTodos');
    if(chkTodos){
        const visiveis = lista.map(l => l.v.id);
        const marcados = visiveis.filter(id => VC.selecionados.has(id)).length;
        chkTodos.checked = visiveis.length > 0 && marcados === visiveis.length;
        chkTodos.indeterminate = marcados > 0 && marcados < visiveis.length;
    }

    vcAtualizarBarraSelecao();

}

// Nomes antigos usados por outras partes da página.
function renderizarVeiculosFaturamento(){ vcRenderizar(); }
function carregarVeiculosFaturamento(){ return vcCarregar(); }

// ---------------------------------------------------------------- edição na linha

function vcEditarLinha(id){
    VC.editando = Number(id);
    vcRenderizar();
    vcEl('leSituacao')?.focus();
}

function vcCancelarLinha(){
    VC.editando = null;
    vcRenderizar();
}

function vcAtualizarLinhaEdicao(){
    const sit = vcEl('leSituacao')?.value;
    const locado = sit === 'locado';
    document.querySelectorAll('#vcLinhaEdicao .le-locado').forEach(el => el.classList.toggle('invisible', !locado));
    document.querySelectorAll('#vcLinhaEdicao .le-disponivel').forEach(el => el.classList.toggle('d-none', sit !== 'disponivel'));
    document.querySelectorAll('#vcLinhaEdicao .le-vendido').forEach(el => el.classList.toggle('d-none', sit !== 'vendido'));
    const inicio = vcEl('leInicio');
    if(inicio) inicio.classList.toggle('d-none', !locado);
}

function vcAtualizarContratosLinha(){
    vcEl('leContrato').innerHTML = vcOpcoesContratos(vcEl('leCliente').value, null);
}

function vcErroLinha(msg){
    vcEl('vcLinhaEdicaoErro')?.classList.toggle('d-none', !msg);
    if(vcEl('leErro')) vcEl('leErro').textContent = msg || '';
}

function vcLerDia(str){
    if(str === '' || str === null || str === undefined) return null;
    const n = Number(str);
    if(!Number.isInteger(n) || n < 1 || n > 31) throw new Error('Dia de vencimento deve ser um número entre 1 e 31.');
    return n;
}

function vcLerValor(str){
    if(str === '' || str === null || str === undefined) return null;
    const n = Number(str);
    if(isNaN(n) || n < 0) throw new Error('Valor mensal inválido.');
    return Math.round(n * 100) / 100;
}

async function vcSalvarLinha(){

    if(VC.salvando) return;
    VC.salvando = true;
    if(vcEl('leBtnSalvar')) vcEl('leBtnSalvar').disabled = true;
    vcErroLinha('');

    let ok = false;
    try {
        const id = VC.editando;
        const sit = vcEl('leSituacao').value;
        if(sit === 'disponivel'){
            await vcAplicar([id], {situacao: 'disponivel', dataFim: vcEl('leDataFim').value || vcHoje()});
        } else if(sit === 'vendido'){
            await vcAplicar([id], {situacao: 'vendido', dataVenda: vcEl('leDataVenda').value || vcHoje(), comprador: vcEl('leComprador').value.trim()});
        } else {
            await vcAplicar([id], {
                situacao: 'locado',
                clienteId: vcEl('leCliente').value,
                contrato: vcEl('leContrato').value,
                dia: vcLerDia(vcEl('leDia').value),
                inicio: vcEl('leInicio').value || null,
                valor: vcLerValor(vcEl('leValor').value)
            });
        }
        ok = true;
    } catch(e){
        vcErroLinha(e.message);
    } finally {
        VC.salvando = false;
        if(vcEl('leBtnSalvar')) vcEl('leBtnSalvar').disabled = false;
    }

    if(ok){
        VC.editando = null;
        await vcRecarregarTudo();
    }

}

// ---------------------------------------------------------------- gravação (linha e em conjunto)

async function vcCriarContrato(clienteId, dataInicial){
    const {data, error} = await supabaseClient
        .from('contratos')
        .insert({cliente_id: Number(clienteId), data_inicial: dataInicial, valor: 0})
        .select('id')
        .single();
    vcLancar(error, 'Erro ao criar contrato');
    return data.id;
}

async function vcEncerrarVinculo(vinculoId, dataFim){
    const {error} = await supabaseClient.from('contratos_veiculos').update({data_fim: dataFim}).eq('id', vinculoId);
    vcLancar(error, 'Erro ao encerrar vínculo');
}

// Recalcula contratos.valor = soma dos veículos ativos. Contrato encerrado
// sem veículos ativos mantém o último total (histórico).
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

// Grava status/comprador/data da venda no cadastro do veículo.
async function vcGravarStatusVeiculos(ids, patch){
    if(ids.length === 0) return;
    const {error} = await supabaseClient.from('veiculos').update(patch).in('id', ids);
    vcLancar(error, 'Erro ao atualizar a situação do veículo');
}

// Veículos que estavam Vendidos e voltaram para Locado/Disponível: status
// 'Ativo' e sem comprador/data da venda (mesma regra da tela de Veículos).
async function vcReativarVendidos(ids){
    const vendidos = ids.filter(id => vcVendido(vcVeiculo(id)));
    await vcGravarStatusVeiculos(vendidos, {status: 'Ativo', comprador: null, data_venda: null});
}

// Aplica a mesma alteração a um ou vários veículos.
// op.situacao 'vendido': {dataVenda, comprador}
// op.situacao 'disponivel': {dataFim}
// op.situacao 'locado': {clienteId, contrato: id | 'novo', dia, inicio, valor}
//   (undefined em dia/inicio/valor = manter o que o veículo já tem)
async function vcAplicar(ids, op){

    const hoje = vcHoje();
    const afetados = new Set();

    if(op.situacao === 'vendido'){
        for(const id of ids){
            const atual = vcVinculoAtual(id);
            if(atual && atual.cv.data_inicio && op.dataVenda < atual.cv.data_inicio){
                throw new Error(`A data da venda é anterior ao início da locação de ${vcVeiculo(id).placa} (${vcData(atual.cv.data_inicio)}).`);
            }
        }
        for(const id of ids){
            const atual = vcVinculoAtual(id);
            if(!atual) continue;
            await vcEncerrarVinculo(atual.cv.id, op.dataVenda);
            afetados.add(atual.c.id);
        }
        await vcGravarStatusVeiculos(ids, {status: 'Vendido', data_venda: op.dataVenda, comprador: op.comprador || null});
        await vcRecalcularTotais([...afetados]);
        return;
    }

    if(op.situacao === 'disponivel'){
        await vcReativarVendidos(ids);
        for(const id of ids){
            const atual = vcVinculoAtual(id);
            if(!atual) continue;
            if(atual.cv.data_inicio && op.dataFim < atual.cv.data_inicio){
                throw new Error(`A data informada é anterior ao início da locação de ${vcVeiculo(id).placa} (${vcData(atual.cv.data_inicio)}).`);
            }
            await vcEncerrarVinculo(atual.cv.id, op.dataFim);
            afetados.add(atual.c.id);
        }
        await vcRecalcularTotais([...afetados]);
        return;
    }

    if(!op.clienteId) throw new Error('Escolha a empresa (cliente).');
    if(!op.contrato) throw new Error('Esta empresa tem mais de um contrato aberto - escolha em qual o veículo fica.');

    await vcReativarVendidos(ids);

    let contratoId;
    if(op.contrato === 'novo'){
        contratoId = await vcCriarContrato(op.clienteId, op.inicio || hoje);
    } else {
        contratoId = Number(op.contrato);
        const c = vcContrato(contratoId);
        if(!c || c.cliente_id !== Number(op.clienteId)) throw new Error('O contrato escolhido não pertence a esta empresa.');
    }

    for(const id of ids){
        const atual = vcVinculoAtual(id);
        if(atual && atual.c.id === contratoId){
            const patch = {};
            const valorAtual = atual.cv.valor === null ? null : Number(atual.cv.valor);
            if(op.valor !== undefined && op.valor !== valorAtual) patch.valor = op.valor;
            if(op.dia !== undefined && op.dia !== (atual.cv.dia_vencimento ?? null)) patch.dia_vencimento = op.dia;
            if(op.inicio !== undefined && op.inicio && op.inicio !== atual.cv.data_inicio) patch.data_inicio = op.inicio;
            if(Object.keys(patch).length){
                const {error} = await supabaseClient.from('contratos_veiculos').update(patch).eq('id', atual.cv.id);
                vcLancar(error, `Erro ao alterar ${vcVeiculo(id).placa}`);
            }
        } else {
            if(atual){
                await vcEncerrarVinculo(atual.cv.id, hoje);
                afetados.add(atual.c.id);
            }
            const {error} = await supabaseClient.from('contratos_veiculos').insert({
                contrato_id: contratoId,
                veiculo_id: id,
                valor: op.valor !== undefined ? op.valor : (atual ? atual.cv.valor : null),
                dia_vencimento: op.dia !== undefined ? op.dia : vcDiaVencimento(atual),
                data_inicio: op.inicio || hoje
            });
            vcLancar(error, `Erro ao vincular ${vcVeiculo(id).placa}`);
        }
    }

    afetados.add(contratoId);
    await vcRecalcularTotais([...afetados]);

}

// ---------------------------------------------------------------- seleção múltipla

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

function vcAbrirEdicaoConjunto(situacao){

    VC.editVeiculos = [...VC.selecionados].filter(id => vcVeiculo(id));
    if(VC.editVeiculos.length === 0) return;
    vcErro('mvErro', '');

    const atuais = VC.editVeiculos.map(vcVinculoAtual);

    vcEl('mvTitulo').textContent = `Editar ${VC.editVeiculos.length} veículo(s) selecionado(s)`;
    vcEl('mvLista').innerHTML = VC.editVeiculos
        .map((id, i) => `<span class="badge ${atuais[i] ? 'bg-success' : 'bg-secondary'} me-1 mb-1">${vcEsc(vcDescVeiculo(vcVeiculo(id)))}${atuais[i] ? ' · ' + vcEsc(atuais[i].c.clientes?.nome ?? '') : ''}</span>`)
        .join('');

    vcEl('mvSituacao').value = situacao || 'locado';

    const clientes = [...new Set(atuais.filter(Boolean).map(a => a.c.cliente_id))];
    const clientePadrao = clientes.length === 1 && atuais.every(Boolean) ? clientes[0] : '';
    vcEl('mvCliente').innerHTML = vcOpcoesClientes(clientePadrao);
    const contratos = [...new Set(atuais.filter(Boolean).map(a => a.c.id))];
    vcEl('mvContrato').innerHTML = vcOpcoesContratos(clientePadrao, contratos.length === 1 ? contratos[0] : null);
    vcEl('mvDia').value = '';
    vcEl('mvInicio').value = '';
    vcEl('mvValor').value = '';
    vcEl('mvDataFim').value = vcHoje();
    vcEl('mvDataVenda').value = vcHoje();
    vcEl('mvComprador').value = '';

    vcAtualizarModalConjunto();
    vcModal('modalVeiculos').show();

}

function vcAtualizarModalConjunto(){
    const sit = vcEl('mvSituacao').value;
    vcEl('mvBlocoLocado').classList.toggle('d-none', sit !== 'locado');
    vcEl('mvBlocoDisponivel').classList.toggle('d-none', sit !== 'disponivel');
    vcEl('mvBlocoVendido').classList.toggle('d-none', sit !== 'vendido');
}

function vcAtualizarContratosModal(){
    vcEl('mvContrato').innerHTML = vcOpcoesContratos(vcEl('mvCliente').value, null);
}

async function vcSalvarConjunto(){

    if(VC.salvando) return;
    VC.salvando = true;
    vcEl('mvBtnSalvar').disabled = true;
    vcErro('mvErro', '');

    let ok = false;
    try {
        const sit = vcEl('mvSituacao').value;
        if(sit === 'disponivel'){
            await vcAplicar(VC.editVeiculos, {situacao: 'disponivel', dataFim: vcEl('mvDataFim').value || vcHoje()});
        } else if(sit === 'vendido'){
            await vcAplicar(VC.editVeiculos, {situacao: 'vendido', dataVenda: vcEl('mvDataVenda').value || vcHoje(), comprador: vcEl('mvComprador').value.trim()});
        } else {
            const diaStr = vcEl('mvDia').value;
            const valorStr = vcEl('mvValor').value;
            await vcAplicar(VC.editVeiculos, {
                situacao: 'locado',
                clienteId: vcEl('mvCliente').value,
                contrato: vcEl('mvContrato').value,
                dia: diaStr === '' ? undefined : vcLerDia(diaStr),
                inicio: vcEl('mvInicio').value || undefined,
                valor: valorStr === '' ? undefined : vcLerValor(valorStr)
            });
        }
        ok = true;
    } catch(e){
        vcErro('mvErro', e.message);
    } finally {
        VC.salvando = false;
        vcEl('mvBtnSalvar').disabled = false;
    }

    if(ok){
        vcModal('modalVeiculos').hide();
        VC.selecionados.clear();
    }
    await vcRecarregarTudo();

}

// ---------------------------------------------------------------- nota de locação por placa

let vcPlacasNota = []; // ids dos veículos escolhidos para a nota

function vcPreencherPlacasNota(){
    const sel = vcEl('notaPlacaSelect');
    if(!sel) return;
    let html = '<option value="">Selecione a placa...</option>';
    vcLinhas().filter(l => l.locado && !vcPlacasNota.includes(l.v.id)).forEach(l => {
        html += `<option value="${l.v.id}">${vcEsc(l.v.placa)} - ${vcEsc(l.atual.c.clientes?.nome ?? '')}</option>`;
    });
    sel.innerHTML = html;
    vcRenderizarPlacasNota();
}

function vcRenderizarPlacasNota(){
    const caixa = vcEl('notaPlacasLista');
    if(!caixa) return;
    vcPlacasNota = vcPlacasNota.filter(id => vcVeiculo(id));
    caixa.innerHTML = vcPlacasNota.length === 0
        ? '<span class="small text-muted">Nenhuma placa escolhida.</span>'
        : vcPlacasNota.map(id => `<span class="badge bg-primary me-1 mb-1">${vcEsc(vcVeiculo(id).placa)} <a href="#" class="text-white ms-1" onclick="vcRemoverPlacaNota(${id}); return false;" title="Retirar">&times;</a></span>`).join('');
}

function vcAdicionarPlacaNota(){
    const id = Number(vcEl('notaPlacaSelect').value);
    if(!id) return;
    vcPlacasNota.push(id);
    vcPreencherPlacasNota();
    vcSugerirVencimentoNota();
    if(typeof atualizarNumeroNotaAuto === 'function') atualizarNumeroNotaAuto();
}

function vcRemoverPlacaNota(id){
    vcPlacasNota = vcPlacasNota.filter(x => x !== id);
    vcPreencherPlacasNota();
}

// Leva os veículos selecionados na tabela para a nota (modo por placa).
function vcNotaDosSelecionados(){
    vcPlacasNota = [...VC.selecionados].filter(id => vcVinculoAtual(id));
    const semContrato = VC.selecionados.size - vcPlacasNota.length;
    if(vcEl('notaModoPlacas')) vcEl('notaModoPlacas').checked = true;
    vcAlternarModoNota();
    vcPreencherPlacasNota();
    vcSugerirVencimentoNota();
    if(typeof atualizarNumeroNotaAuto === 'function') atualizarNumeroNotaAuto();
    vcEl('notaCard')?.scrollIntoView({behavior: 'smooth', block: 'start'});
    if(semContrato > 0) alert(`${semContrato} veículo(s) Disponível(is) não entram na nota.`);
}

function vcAlternarModoNota(){
    const porPlaca = vcEl('notaModoPlacas')?.checked;
    vcEl('notaBlocoContrato')?.classList.toggle('d-none', !!porPlaca);
    vcEl('notaBlocoPlacas')?.classList.toggle('d-none', !porPlaca);
    if(typeof atualizarNumeroNotaAuto === 'function') atualizarNumeroNotaAuto();
}

// Se todas as placas têm o mesmo dia de vencimento e o campo Vencimento
// está vazio, sugere a data no mês de referência.
function vcSugerirVencimentoNota(){
    const campo = vcEl('notaVencimento');
    if(!campo || campo.value) return;
    const dias = [...new Set(vcPlacasNota.map(id => vcDiaVencimento(vcVinculoAtual(id))).filter(d => d != null))];
    if(dias.length !== 1) return;
    const mes = vcEl('notaMesReferencia')?.value || vcHoje().slice(0, 7);
    const [a, m] = mes.split('-').map(Number);
    const ultimo = new Date(a, m, 0).getDate();
    campo.value = `${mes}-${String(Math.min(dias[0], ultimo)).padStart(2, '0')}`;
}

// Usado por gerarNotaLocacao() (faturamento.js) no modo "Por placa".
// Devolve {contratoId, linhas} ou lança um erro com a mensagem para o usuário.
function vcDadosNotaPorPlacas(mesRef){
    if(vcPlacasNota.length === 0) throw new Error('Escolha pelo menos uma placa.');
    const [ano, mes] = mesRef.split('-').map(Number);
    const inicio = `${mesRef}-01`;
    const fim = `${mesRef}-${String(new Date(ano, mes, 0).getDate()).padStart(2, '0')}`;
    const itens = vcPlacasNota.map(id => {
        const v = vcVeiculo(id);
        const cv = VC.vinculos
            .filter(x => x.veiculo_id === id && (!x.data_inicio || x.data_inicio <= fim) && (!x.data_fim || x.data_fim > inicio))
            .sort((a, b) => (b.data_inicio || '').localeCompare(a.data_inicio || '') || b.id - a.id)[0];
        if(!cv) throw new Error(`${v.placa} não estava locado no mês de referência.`);
        return {v, cv, c: vcContrato(cv.contrato_id)};
    });
    const clientes = [...new Set(itens.map(i => i.c?.cliente_id))];
    if(clientes.length > 1){
        throw new Error('As placas escolhidas são de empresas diferentes. Gere uma nota para cada empresa.');
    }
    return {
        contratoId: itens[0].c.id,
        linhas: itens.map(i => ({veiculo_id: i.v.id, placa: i.v.placa || '', modelo: i.v.modelo || '', valor: Number(i.cv.valor) || 0}))
    };
}

// ---------------------------------------------------------------- nota de serviço

// Nota de Serviço (pedido do Sérgio, 2026-12-04): ícone ao lado de "Gerar
// Nota de Locação" e em cada veículo. Abre um formulário com o veículo, o
// destinatário (vem do contrato atual do veículo, pode trocar), datas,
// número e os serviços (descrição + valor). Gera a nota no mesmo layout
// (montarHtmlNotaLocacao com tipo 'servico', subtítulo "SERVIÇO VEÍCULO
// <placa>") e salva o lançamento em Faturamento (tipo_nota 'servico').

let nsItens = [];

function nsAbrir(veiculoId){
    vcErro('nsErro', '');
    let opcoes = '<option value="">Selecione o veículo...</option>';
    vcLinhas().filter(l => !l.vendido).forEach(l => {
        const desc = [l.v.fabricante, l.v.modelo].filter(Boolean).join(' ');
        const cli = l.atual?.c.clientes?.nome;
        opcoes += `<option value="${l.v.id}">${vcEsc(l.v.placa)}${desc ? ' - ' + vcEsc(desc) : ''}${cli ? ' (' + vcEsc(cli) + ')' : ''}</option>`;
    });
    vcEl('nsVeiculo').innerHTML = opcoes;
    let id = veiculoId ? Number(veiculoId) : null;
    if(!id && VC.selecionados.size === 1) id = [...VC.selecionados][0];
    vcEl('nsVeiculo').value = id ? String(id) : '';
    vcEl('nsCliente').innerHTML = vcOpcoesClientes('');
    vcEl('nsDataEmissao').value = vcHoje();
    vcEl('nsVencimento').value = '';
    vcEl('nsNumero').value = '';
    nsItens = [{descricao: '', valor: null}];
    nsVeiculoMudou();
    nsRenderItens();
    vcModal('modalNotaServico').show();
}

// Reabre o modal de Nota de Serviço preenchido com os dados salvos de um
// lançamento de Faturamento (ícone "Editar nota" na aba Financeiro >
// Faturamento). Chamada por editarNotaDoLancamento() em faturamento.js.
function nsAbrirParaEdicao(f){

    const d = f.nota_dados || {};

    nsAbrir(d.veiculoId || null);

    if(d.clienteId) vcEl('nsCliente').value = String(d.clienteId);
    vcEl('nsDataEmissao').value = d.dataEmissao || f.data || vcHoje();
    vcEl('nsVencimento').value = d.vencimento || f.vencimento || '';
    vcEl('nsNumero').value = f.numero_nota || '';

    nsItens = (Array.isArray(d.itens) && d.itens.length)
        ? d.itens.map(it => ({descricao: it.descricao || '', valor: it.valor ?? null}))
        : [{descricao: '', valor: null}];

    nsRenderItens();

}

// Ao escolher o veículo, o destinatário vem do contrato atual dele.
function nsVeiculoMudou(){
    const atual = vcVinculoAtual(vcEl('nsVeiculo').value);
    if(atual) vcEl('nsCliente').value = String(atual.c.cliente_id);
}

function nsRenderItens(){
    vcEl('nsItens').innerHTML = nsItens.map((it, i) => `
        <div class="d-flex gap-2 mb-2">
            <input type="text" class="form-control" placeholder="Descrição do serviço" value="${vcEsc(it.descricao)}" oninput="nsAlterarItem(${i}, 'descricao', this.value)">
            <input type="number" step="0.01" min="0" class="form-control" style="max-width:150px" placeholder="Valor" value="${it.valor ?? ''}" oninput="nsAlterarItem(${i}, 'valor', this.value)">
            <button type="button" class="btn btn-outline-danger" title="Remover" onclick="nsRemoverItem(${i})" ${nsItens.length === 1 ? 'disabled' : ''}><i class="bi bi-x-lg"></i></button>
        </div>`).join('');
    nsAtualizarTotal();
}

function nsAtualizarTotal(){
    const total = nsItens.reduce((s, it) => s + (Number(it.valor) || 0), 0);
    vcEl('nsTotal').textContent = vcMoeda(total) || 'R$ 0,00';
}

function nsAlterarItem(i, campo, valor){
    nsItens[i][campo] = campo === 'valor' ? (valor === '' ? null : Number(valor)) : valor;
    if(campo === 'valor') nsAtualizarTotal();
}

function nsAdicionarItem(){
    nsItens.push({descricao: '', valor: null});
    nsRenderItens();
    const campos = vcEl('nsItens').querySelectorAll('input[type=text]');
    campos[campos.length - 1]?.focus();
}

function nsRemoverItem(i){
    if(nsItens.length <= 1) return;
    nsItens.splice(i, 1);
    nsRenderItens();
}

async function nsGerar(){

    vcErro('nsErro', '');

    const veiculoId = Number(vcEl('nsVeiculo').value);
    const clienteId = Number(vcEl('nsCliente').value);
    const itens = nsItens
        .map(it => ({descricao: (it.descricao || '').trim(), valor: it.valor === null || it.valor === '' ? null : Number(it.valor)}))
        .filter(it => it.descricao || it.valor !== null);

    if(!veiculoId){ vcErro('nsErro', 'Selecione o veículo.'); return; }
    if(!clienteId){ vcErro('nsErro', 'Selecione o destinatário (cliente).'); return; }
    if(itens.length === 0){ vcErro('nsErro', 'Informe pelo menos um serviço com descrição e valor.'); return; }
    const invalido = itens.find(it => !it.descricao || it.valor === null || isNaN(it.valor) || it.valor < 0);
    if(invalido){ vcErro('nsErro', 'Cada serviço precisa de descrição e valor (maior ou igual a zero).'); return; }

    // Abre a aba já no clique (antes de esperar o banco), para o navegador
    // não bloquear como pop-up.
    const janela = window.open('', '_blank');
    if(!janela){ vcErro('nsErro', 'O navegador bloqueou a nova aba. Permita pop-ups para este site e tente de novo.'); return; }

    try {
        const {data: cliente, error} = await supabaseClient
            .from('clientes')
            .select('nome, cpf_cnpj, cep, logradouro, numero_endereco, bairro, uf, cidade')
            .eq('id', clienteId)
            .single();
        if(error) throw new Error(error.message);

        const v = vcVeiculo(veiculoId);
        const atual = vcVinculoAtual(veiculoId);
        const contratoId = atual && atual.c.cliente_id === clienteId ? atual.c.id : null;
        const total = Math.round(itens.reduce((s, it) => s + it.valor, 0) * 100) / 100;
        const dataEmissaoIso = vcEl('nsDataEmissao').value || vcHoje();
        const vencimentoIso = vcEl('nsVencimento').value || '';
        const numero = vcEl('nsNumero').value.trim();
        const fmt = n => n.toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'});

        const html = montarHtmlNotaLocacao({
            tipo: 'servico',
            numero,
            placa: v.placa || '',
            modelo: v.modelo || '',
            dataEmissaoFmt: vcData(dataEmissaoIso),
            vencimentoFmt: vcData(vencimentoIso),
            nomeCliente: cliente.nome || '',
            endereco: typeof formatarEnderecoCliente === 'function' ? formatarEnderecoCliente(cliente) : '',
            cep: cliente.cep || '',
            cidade: cliente.cidade || '',
            uf: cliente.uf || '',
            cnpj: cliente.cpf_cnpj || '',
            linhas: itens.map(it => ({descricao: it.descricao, valorFmt: fmt(it.valor)})),
            totalFmt: fmt(total)
        });
        janela.document.write(html);
        janela.document.close();

        vcModal('modalNotaServico').hide();

        const notaDados = {
            veiculoId,
            clienteId,
            dataEmissao: dataEmissaoIso,
            vencimento: vencimentoIso,
            itens: itens.map(it => ({descricao: it.descricao, valor: it.valor}))
        };

        try {
            await salvarLancamentoDaNota({
                tipo: 'servico',
                data: dataEmissaoIso,
                contratoId,
                clienteId,
                total,
                numero,
                mes: dataEmissaoIso.slice(0, 7),
                vencimento: vencimentoIso,
                placas: v.placa || '',
                html,
                notaDados
            });
        } catch(e){
            alert('A nota de serviço foi gerada, mas não foi possível salvá-la em Faturamento: ' + e.message);
        }
    } catch(e){
        janela.close();
        vcErro('nsErro', 'Erro ao gerar a nota de serviço: ' + e.message);
    }

}

// ---------------------------------------------------------------- inicialização

document.addEventListener('DOMContentLoaded', () => {
    vcEl('filtroVeiculoPlaca')?.addEventListener('input', vcRenderizar);
    vcEl('filtroVeiculoSituacao')?.addEventListener('change', vcRenderizar);
    vcEl('vcSelecionarTodos')?.addEventListener('change', e => vcSelecionarTodosVisiveis(e.target.checked));
    vcEl('mvSituacao')?.addEventListener('change', vcAtualizarModalConjunto);
    vcEl('mvCliente')?.addEventListener('change', vcAtualizarContratosModal);
    vcEl('notaModoContrato')?.addEventListener('change', vcAlternarModoNota);
    vcEl('notaModoPlacas')?.addEventListener('change', vcAlternarModoNota);
    vcEl('nsVeiculo')?.addEventListener('change', nsVeiculoMudou);
});

vcCarregar();
