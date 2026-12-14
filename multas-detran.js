// Cadastros > Multas: botão "Consultar DETRAN" (pedido do Sérgio, 2026-12-14).
//
// Para o veículo filtrado, consulta o Dossiê do Veículo no portal do
// DETRAN/SC, compara com as multas do sistema (pelo número do auto) e:
//  1. copia a linha digitável dos boletos em aberto para o ícone Código de
//     Barras (fica vermelho) - só nas multas que NÃO estão PAGO/AGENDADO;
//  2. cadastra as infrações que ainda não existem no sistema (sem duplicar
//     pelo número do auto), com data limite de defesa/indicação;
//  3. baixa o PDF da infração no DETRAN e anexa no clipe (Google Drive);
//  4. abre o e-mail já existente (envelope) para cada infração nova, com o
//     requerimento certo (órgão 300 = DNIT -> Requerimento DNIT e assunto
//     "Preencher e assinar pelo GOV"). O envio continua sendo confirmado
//     pelo usuário no botão ENVIAR E-MAIL; a Data Email só é gravada depois
//     da confirmação do Gmail (função já existente);
//  5. mostra um resumo no final.
// Nunca paga nada e nunca mexe em multa PAGO/AGENDADO.
//
// COMO FALA COM O DETRAN
// O site é estático e o portal do DETRAN exige login gov.br, então a leitura
// do dossiê acontece no próprio Chrome do usuário: o botão abre a janela do
// DETRAN e o script "Alugar - Ponte DETRAN" (Tampermonkey, arquivo
// detran-ponte.user.js) que roda nessa janela faz a consulta, lê os dados e os
// PDFs e devolve para esta página por postMessage. Login, CAPTCHA ou
// confirmação de segurança: o usuário resolve na janela do DETRAN.

const DETRAN_ORIGEM = 'https://servicos.detran.sc.gov.br';
const DETRAN_URL_CONSULTA = DETRAN_ORIGEM + '/consulta-dossie-veiculo';
const DETRAN_CANAL = 'alugar-detran';
const DETRAN_URL_SCRIPT = 'https://sergiolopesaguiar.github.io/alugar/detran-ponte.user.js';
// Favorito alternativo (sem extensão): carrega o mesmo script na aba do DETRAN.
const DETRAN_FAVORITO = "javascript:(function(){var s=document.createElement('script');s.src='" + DETRAN_URL_SCRIPT + "?t='+Date.now();document.body.appendChild(s);})();";
const DETRAN_ORGAO_DNIT = 300;
const DETRAN_SUFIXO_ASSUNTO_DNIT = 'Preencher e assinar pelo GOV';

// Fase de teste: só estas placas podem ser consultadas. Para liberar para
// todos os veículos, troque por: const DETRAN_PLACAS_LIBERADAS = null;
const DETRAN_PLACAS_LIBERADAS = ['BCB3J49'];

// ====================================================================== funções puras
// (sem DOM/rede - testadas isoladamente)

// "55324758N " -> "55324758N"; "1V 1971215" -> "1V1971215" (só para comparar).
function detranNormAuto(n){
    return String(n || '').replace(/\s+/g, '').toUpperCase();
}

// Linha digitável -> só dígitos (mesma regra do ícone Código de Barras).
function detranDigitos(linha){
    return String(linha || '').replace(/\D/g, '');
}

// Órgão autuador: 1º pedaço do protocolo ("300.7455.S045789031" -> 300);
// sem protocolo, tenta o débito ("UF:RD-000300-S045789031-7455").
function detranOrgaoDaInfracao(inf, debito){
    const p = String(inf?.protocolo || '').split('.')[0].trim();
    if(/^\d+$/.test(p)) return Number(p);
    const m = String(debito?.descricaoClasse || '').match(/RD-(\d+)-/);
    return m ? Number(m[1]) : null;
}

// Código da infração (ex.: 7455): 2º pedaço do protocolo.
function detranCodigoInfracao(inf){
    const p = String(inf?.protocolo || '').split('.');
    return p.length >= 3 && /^\d+$/.test(p[1].trim()) ? p[1].trim() : null;
}

function detranEhDnit(orgao){
    return Number(orgao) === DETRAN_ORGAO_DNIT;
}

// Débito (boleto) de uma infração: o descricaoClasse traz o número do auto.
function detranDebitoDoAuto(debitos, numeroAuto){
    const alvo = detranNormAuto(numeroAuto);
    if(!alvo) return null;
    return (debitos || []).find(d => {
        const desc = detranNormAuto(d.descricaoClasse);
        return desc.includes('-' + alvo + '-') || desc.endsWith('-' + alvo) || desc.includes(alvo);
    }) || null;
}

// PAGO / AGENDADO / pendente a partir do texto livre "Registro Pg Detran"
// (mesma regra do ícone Código de Barras, repetida aqui para os testes).
function detranSituacaoPg(texto){
    if(typeof situacaoPagamentoDetran === 'function') return situacaoPagamentoDetran(texto);
    const t = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
    if(/NAO\s+PAGO/.test(t)) return 'pendente';
    if(t.includes('PAGO')) return 'pago';
    if(t.includes('AGENDAD')) return 'agendado';
    return 'pendente';
}

// Compara o dossiê com o sistema e diz o que fazer, sem gravar nada.
//   veiculoId: id do veículo consultado
//   multas:    TODAS as multas do sistema [{id, veiculo_id, numero_auto, registro_pg_detran, codigo_barras}]
//   dados:     {infracoes, debitos} vindos do DETRAN
function detranPlanejar(veiculoId, multas, dados){

    const porAuto = new Map();
    (multas || []).forEach(m => {
        const k = detranNormAuto(m.numero_auto);
        if(k && !porAuto.has(k)) porAuto.set(k, m);
    });

    const plano = {
        infracoes: [],          // todas as infrações em aberto no DETRAN (sem repetir)
        novas: [],              // {inf, debito, orgao}
        codigos: [],            // {multa, codigo, anterior, debito}
        jaComCodigo: [],        // {multa, debito}
        pagasOuAgendadas: [],   // {multa, debito, situacao}
        semBoleto: [],          // {multa|inf, debito} débito sem linha digitável
        outroVeiculo: [],       // {multa, inf} auto cadastrado em outro veículo
        debitosSemMulta: []     // débitos que não são de nenhuma infração (IPVA, licenciamento...)
    };

    const vistos = new Set();
    (dados.infracoes || []).forEach(inf => {
        const k = detranNormAuto(inf.numeroAuto);
        if(!k || vistos.has(k)) return;
        vistos.add(k);
        plano.infracoes.push(inf);
    });

    const debitosUsados = new Set();

    plano.infracoes.forEach(inf => {
        const k = detranNormAuto(inf.numeroAuto);
        const debito = detranDebitoDoAuto(dados.debitos, inf.numeroAuto);
        if(debito) debitosUsados.add(debito);
        const multa = porAuto.get(k);

        if(!multa){
            plano.novas.push({inf, debito, orgao: detranOrgaoDaInfracao(inf, debito)});
            return;
        }
        if(Number(multa.veiculo_id) !== Number(veiculoId)){
            plano.outroVeiculo.push({multa, inf});
            return;
        }
        if(!debito) return;
        const situacao = detranSituacaoPg(multa.registro_pg_detran);
        if(situacao === 'pago' || situacao === 'agendado'){
            plano.pagasOuAgendadas.push({multa, debito, situacao});
            return;
        }
        const codigo = detranDigitos(debito.linhaDigitavel);
        if(!codigo){
            plano.semBoleto.push({multa, debito});
            return;
        }
        if(detranDigitos(multa.codigo_barras) === codigo){
            plano.jaComCodigo.push({multa, debito});
            return;
        }
        plano.codigos.push({multa, codigo, anterior: multa.codigo_barras || null, debito});
    });

    // Débitos de multas já cadastradas que não aparecem em "infrações em aberto".
    (dados.debitos || []).forEach(d => {
        if(debitosUsados.has(d)) return;
        const multa = [...porAuto.entries()].find(([k]) => detranNormAuto(d.descricaoClasse).includes(k))?.[1];
        if(!multa || Number(multa.veiculo_id) !== Number(veiculoId)){
            plano.debitosSemMulta.push(d);
            return;
        }
        debitosUsados.add(d);
        const situacao = detranSituacaoPg(multa.registro_pg_detran);
        if(situacao === 'pago' || situacao === 'agendado'){ plano.pagasOuAgendadas.push({multa, debito: d, situacao}); return; }
        const codigo = detranDigitos(d.linhaDigitavel);
        if(!codigo){ plano.semBoleto.push({multa, debito: d}); return; }
        if(detranDigitos(multa.codigo_barras) === codigo){ plano.jaComCodigo.push({multa, debito: d}); return; }
        plano.codigos.push({multa, codigo, anterior: multa.codigo_barras || null, debito: d});
    });

    return plano;
}

// Linha da tabela multas para uma infração nova.
function detranRegistroNovaMulta(veiculoId, nova, hojeIso){
    const inf = nova.inf;
    const dh = String(inf.dataHoraAutuacao || '');
    const local = String(inf.localInfracao || '').replace(/\s+/g, ' ').trim();
    const mun = local.match(/-\s*([^-]+)\/([A-Z]{2})\s*$/);
    const limite = inf.dataLimiteDefesa ? String(inf.dataLimiteDefesa).slice(0, 10) : null;
    const codigo = detranDigitos(nova.debito?.linhaDigitavel);
    const obs = [
        inf.descricao ? String(inf.descricao).trim() : '',
        limite ? `Limite defesa/indicação (DETRAN): ${limite.split('-').reverse().join('/')}` : '',
        `Cadastrada pela consulta DETRAN em ${String(hojeIso).split('-').reverse().join('/')}`
    ].filter(Boolean).join(' | ');
    return {
        veiculo_id: Number(veiculoId),
        numero_auto: String(inf.numeroAuto || '').trim(),
        orgao_autuador: nova.orgao != null ? String(nova.orgao) : null,
        codigo_infracao: detranCodigoInfracao(inf),
        descricao: inf.descricao ? String(inf.descricao).trim() : null,
        data_infracao: /^\d{4}-\d{2}-\d{2}/.test(dh) ? dh.slice(0, 10) : null,
        hora_infracao: /T(\d{2}:\d{2})/.test(dh) ? dh.match(/T(\d{2}:\d{2})/)[1] : null,
        local_infracao: local || null,
        municipio: mun ? mun[1].trim() : null,
        uf: mun ? mun[2] : null,
        valor: inf.valor != null ? Number(inf.valor) : null,
        vencimento: nova.debito?.dataVencimentoOriginal ? String(nova.debito.dataVencimentoOriginal).slice(0, 10) : null,
        status: [inf.situacao, inf.status].filter(Boolean).join(' - ') || null,
        data_consulta: hojeIso,
        data_limite_defesa: limite,
        registro_pg_detran: 'AGUARDANDO',
        codigo_barras: codigo || null,
        observacao: obs
    };
}

// Assunto do e-mail: acrescenta "Preencher e assinar pelo GOV" quando houver multa DNIT.
function detranAssuntoComDnit(assunto, temDnit){
    if(!temDnit || String(assunto).includes(DETRAN_SUFIXO_ASSUNTO_DNIT)) return assunto;
    return `${assunto} – ${DETRAN_SUFIXO_ASSUNTO_DNIT}`;
}

function detranPlacaLiberada(placa){
    return !DETRAN_PLACAS_LIBERADAS || DETRAN_PLACAS_LIBERADAS.includes(String(placa || '').toUpperCase());
}

// ====================================================================== assunto do e-mail (DNIT)
// Envolve montarAssuntoEmail (multas-email.js): multa com órgão autuador 300
// (DNIT) ganha "Preencher e assinar pelo GOV" no assunto. Só vale para multas
// com orgao_autuador gravado (as cadastradas pela consulta DETRAN).
if(typeof montarAssuntoEmail === 'function' && !montarAssuntoEmail.__detran){
    const original = montarAssuntoEmail;
    const novo = function(itens){
        const temDnit = (itens || []).some(i => {
            const m = typeof multaPorId === 'function' ? multaPorId(Number(i.multa_id)) : null;
            return m && detranEhDnit(m.orgao_autuador);
        });
        return detranAssuntoComDnit(original(itens), temDnit);
    };
    novo.__detran = true;
    montarAssuntoEmail = novo;   // eslint-disable-line no-global-assign
}

// ====================================================================== estado
let detranExec = null;   // execução em andamento

function detranHoraBr(d){
    return (d || new Date()).toLocaleString('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
}

function detranUltimaConsulta(placa){
    try { return JSON.parse(localStorage.getItem('alugarDetranUltima:' + placa) || 'null'); } catch(e){ return null; }
}

// ====================================================================== botão (ao lado dos requerimentos)
function detranAtualizarBotao(){
    const b = document.getElementById('btnConsultarDetran');
    if(!b) return;
    const placa = document.getElementById('filtroPlaca')?.value || '';
    const veic = (veiculosCache || []).find(v => v.placa === placa);
    const ult = placa ? detranUltimaConsulta(placa) : null;
    if(!placa){
        b.disabled = true;
        b.title = 'Consultar DETRAN: filtre uma placa primeiro';
    } else if(!detranPlacaLiberada(placa)){
        b.disabled = true;
        b.title = `Consultar DETRAN em fase de teste: liberado só para ${DETRAN_PLACAS_LIBERADAS.join(', ')}`;
    } else if(!veic?.renavam){
        b.disabled = true;
        b.title = 'Este veículo não tem Renavam cadastrado (Cadastros > Veículos) - o DETRAN exige placa + Renavam';
    } else {
        b.disabled = false;
        b.title = 'Consultar multas e boletos desta placa no DETRAN/SC' + (ult ? ` (última consulta: ${detranHoraBr(new Date(ult.em))})` : '');
    }
}

function detranInstalarBotao(){
    if(document.getElementById('btnConsultarDetran')) return;
    const ref = document.getElementById('btnReq_dnit');
    if(!ref) return;
    const b = document.createElement('button');
    b.id = 'btnConsultarDetran';
    b.className = 'btn btn-outline-danger';
    b.disabled = true;
    b.innerHTML = '<i class="bi bi-search"></i> Consultar DETRAN';
    b.onclick = () => consultarDetran();
    ref.insertAdjacentElement('afterend', b);
    detranAtualizarBotao();
}

if(typeof filtrarPorPlaca === 'function' && !filtrarPorPlaca.__detran){
    const orig = filtrarPorPlaca;
    const novo = function(){ const r = orig.apply(this, arguments); detranAtualizarBotao(); return r; };
    novo.__detran = true;
    filtrarPorPlaca = novo;   // eslint-disable-line no-global-assign
}

if(typeof document !== 'undefined'){
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', detranInstalarBotao);
    else detranInstalarBotao();
}

// ====================================================================== modal / log
function detranModal(){
    const el = garantirModal('modalConsultaDetran', 'modal-xl');
    if(!el.dataset.pronto){
        el.dataset.pronto = '1';
        el.setAttribute('data-bs-backdrop', 'static');
    }
    return el;
}

function detranDesenhar(){
    const x = detranExec;
    if(!x) return;
    const el = detranModal();
    const r = x.resumo;
    const linhasLog = x.log.map(l => `<div class="small ${l.cls || ''}">${meEsc(l.hora)} – ${l.html}</div>`).join('');
    const pend = r.pendencias.map(p => `<li>${p}</li>`).join('');
    const novasHtml = x.novas.map(n => `
        <tr>
            <td>${meEsc(n.registro.numero_auto)}${detranEhDnit(n.registro.orgao_autuador) ? ' <span class="badge bg-warning text-dark">DNIT</span>' : ''}</td>
            <td>${meEsc(n.registro.data_infracao ? meFmtData(n.registro.data_infracao) : '')}</td>
            <td class="text-end text-nowrap">R$ ${meFmtValor(n.registro.valor)}</td>
            <td>${n.registro.data_limite_defesa ? meFmtData(n.registro.data_limite_defesa) : '<span class="text-danger">sem data</span>'}</td>
            <td>${n.id ? '<i class="bi bi-check-circle text-success"></i> #' + n.id : (n.erro ? '<span class="text-danger">' + meEsc(n.erro) + '</span>' : '...')}</td>
            <td>${n.anexado ? '<i class="bi bi-paperclip text-success"></i> anexado' : (n.pdf ? 'PDF baixado' : (n.pdfErro ? '<span class="text-danger">' + meEsc(n.pdfErro) + '</span>' : '...'))}</td>
            <td>${n.emailEnviado ? '<i class="bi bi-envelope-check text-success"></i> enviado' : (n.id ? `<button class="btn btn-sm btn-outline-primary py-0" onclick="detranAbrirEmail(${n.id})"><i class="bi bi-envelope"></i> preparar</button>` : '')}</td>
        </tr>`).join('');

    const botoes = [];
    if(x.fase === 'aguardando-anexo') botoes.push('<button class="btn btn-primary" onclick="detranAnexarPdfs()"><i class="bi bi-google"></i> Conectar Google e anexar os PDFs</button>');
    if(x.fase === 'aguardando-email') botoes.push(`<button class="btn btn-primary" onclick="detranIniciarEmails()"><i class="bi bi-envelope"></i> Preparar e-mail${x.novas.filter(n => n.id && !n.emailEnviado).length > 1 ? 's' : ''} das infrações novas</button>`);

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-search"></i> Consulta DETRAN/SC – ${meEsc(x.placa)}</h5>
            <button type="button" class="btn-close" onclick="detranFechar()"></button>
        </div>
        <div class="modal-body">
            ${x.aviso ? `<div class="alert alert-${x.aviso.tipo} py-2">${x.aviso.html}</div>` : ''}
            <div class="row g-2 mb-3">
                ${[
                    ['Placa consultada', meEsc(x.placa)],
                    ['Multas em aberto no DETRAN', r.encontradas ?? '–'],
                    ['Boletos no DETRAN', r.boletos ?? '–'],
                    ['Novas infrações cadastradas', r.novas],
                    ['Códigos de barras inseridos', r.codigos],
                    ['Documentos anexados', r.anexos],
                    ['E-mails enviados', r.emails],
                    ['Consulta', r.em ? meEsc(detranHoraBr(new Date(r.em))) : 'em andamento']
                ].map(([t, v]) => `<div class="col-6 col-md-3"><div class="border rounded p-2 h-100"><div class="small text-muted">${t}</div><div class="fw-bold">${v}</div></div></div>`).join('')}
            </div>
            ${x.novas.length ? `
            <h6>Infrações novas</h6>
            <div class="table-responsive mb-3"><table class="table table-sm align-middle mb-0">
                <thead><tr><th>Auto</th><th>Data</th><th class="text-end">Valor</th><th>Limite defesa/indicação</th><th>Cadastro</th><th>PDF</th><th>E-mail</th></tr></thead>
                <tbody>${novasHtml}</tbody>
            </table></div>` : ''}
            ${r.pendencias.length ? `<h6>Pendências / avisos</h6><ul class="small">${pend}</ul>` : ''}
            <details ${x.fase === 'fim' ? '' : 'open'}><summary class="small">Andamento</summary><div class="mt-1">${linhasLog}</div></details>
        </div>
        <div class="modal-footer">
            ${botoes.join('')}
            <button class="btn btn-outline-secondary" onclick="detranFechar()">${x.fase === 'fim' ? 'Fechar' : 'Fechar janela'}</button>
        </div>`;
}

function detranLog(html, cls){
    if(!detranExec) return;
    detranExec.log.push({hora: new Date().toLocaleTimeString('pt-BR'), html, cls});
    detranDesenhar();
}

function detranPendencia(html){
    detranExec.resumo.pendencias.push(html);
}

function detranFechar(){
    const x = detranExec;
    if(x && x.fase !== 'fim' && x.fase !== 'erro' && !confirm('A consulta ainda não terminou. Fechar mesmo assim? (o que já foi gravado continua gravado)')) return;
    if(x) detranEncerrarPonte();
    esconderModal(document.getElementById('modalConsultaDetran'));
}

// ====================================================================== ponte com a janela do DETRAN
function detranEnviar(msg){
    const x = detranExec;
    if(!x || !x.janela || x.janela.closed) return false;
    try {
        x.janela.postMessage(Object.assign({canal: DETRAN_CANAL, id: x.id}, msg), DETRAN_ORIGEM);
        return true;
    } catch(e){ return false; }
}

function detranEncerrarPonte(){
    const x = detranExec;
    if(!x) return;
    clearInterval(x.timerPing);
    clearTimeout(x.timerAviso);
    detranEnviar({tipo: 'encerrar'});
}

if(typeof window !== 'undefined') window.addEventListener('message', e => {
    if(e.origin !== DETRAN_ORIGEM) return;
    const d = e.data;
    const x = detranExec;
    if(!d || d.canal !== DETRAN_CANAL || !x || d.id !== x.id) return;
    detranReceber(d).catch(err => detranLog('Erro: ' + meEsc(err.message), 'text-danger'));
});

async function detranReceber(d){
    const x = detranExec;
    switch(d.tipo){
        case 'ack':
            if(!x.ack){
                x.ack = true;
                clearInterval(x.timerPing);
                clearTimeout(x.timerAviso);
                x.aviso = null;
                detranLog('Janela do DETRAN conectada.');
            }
            break;
        case 'status':
            detranLog(meEsc(d.texto));
            break;
        case 'login':
            x.aviso = {tipo: 'warning', html: '<b>Faça o login no DETRAN (gov.br)</b> na janela que abriu. A consulta continua sozinha depois do login; se não continuar, volte aqui e clique em <b>Consultar DETRAN</b> de novo.'};
            detranLog('O DETRAN pediu login (gov.br) - aguardando o usuário.', 'text-warning');
            break;
        case 'erro':
            x.fase = 'erro';
            x.aviso = {tipo: 'danger', html: meEsc(d.texto)};
            detranPendencia(meEsc(d.texto));
            detranLog('DETRAN: ' + meEsc(d.texto), 'text-danger');
            detranFinalizar();
            break;
        case 'dados':
            await detranProcessarDados(d);
            break;
        case 'pdf':
            detranReceberPdf(d);
            break;
        case 'pdfs-fim':
            await detranDepoisDosPdfs();
            break;
    }
}

// Clique no botão "Consultar DETRAN".
function consultarDetran(){

    const placa = document.getElementById('filtroPlaca')?.value || '';
    const veic = (veiculosCache || []).find(v => v.placa === placa);
    if(!veic){ alert('Filtre uma placa primeiro.'); return; }
    if(!detranPlacaLiberada(placa)){ alert(`Consultar DETRAN está em fase de teste, liberado só para: ${DETRAN_PLACAS_LIBERADAS.join(', ')}.`); return; }
    if(!veic.renavam){ alert('Este veículo não tem Renavam cadastrado - o DETRAN exige placa + Renavam.'); return; }
    if(detranExec && !['fim', 'erro'].includes(detranExec.fase) && !confirm('Já existe uma consulta em andamento. Começar de novo?')) return;

    // Abre a janela já (precisa ser resposta direta ao clique, senão o Chrome bloqueia).
    // Abre em aba (não em janela pop-up) para a barra de favoritos aparecer
    // (favorito "Ponte DETRAN", alternativa ao Tampermonkey).
    const janela = window.open(DETRAN_URL_CONSULTA, 'alugarDetran');
    if(!janela){
        alert('O Chrome bloqueou a janela do DETRAN. Permita pop-ups para este site e tente de novo.');
        return;
    }

    if(detranExec) detranEncerrarPonte();

    detranExec = {
        id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        placa, veiculo: veic, janela, ack: false, fase: 'consultando',
        log: [], novas: [], aviso: null, pdfsEsperados: 0,
        resumo: {encontradas: null, boletos: null, novas: 0, codigos: 0, anexos: 0, emails: 0, pendencias: [], em: null}
    };

    mostrarModal(detranModal());
    detranLog(`Abrindo o DETRAN para ${meEsc(placa)} (Renavam ${meEsc(veic.renavam)})...`);

    const pedido = {tipo: 'consultar', placa, renavam: String(veic.renavam).replace(/\D/g, '')};
    detranExec.timerPing = setInterval(() => detranEnviar(pedido), 1500);
    detranExec.timerAviso = setTimeout(() => {
        if(detranExec.ack) return;
        detranExec.aviso = {tipo: 'warning', html: `<b>A aba do DETRAN abriu, mas a "Ponte DETRAN" não respondeu</b> (por isso placa e Renavam não foram preenchidos). Use UMA das opções:<br>
            <b>A) Favorito (sem instalar nada):</b> arraste este botão para a barra de favoritos do Chrome
            <a class="btn btn-sm btn-danger py-0 mx-1" href="${DETRAN_FAVORITO}" onclick="alert('Arraste este botão para a barra de favoritos (Ctrl+Shift+B mostra a barra). Depois, na aba do DETRAN, clique no favorito.'); return false;"><i class="bi bi-bookmark-star"></i> Ponte DETRAN</a>
            e depois clique nele <b>na aba do DETRAN</b> — a consulta começa na hora.<br>
            <b>B) Tampermonkey:</b> com a extensão instalada, abra <a href="${DETRAN_URL_SCRIPT}" target="_blank" rel="noopener">o script</a> e clique em Instalar; em <i>chrome://extensions</i> &gt; Tampermonkey &gt; Detalhes, ligue <b>"Permitir scripts de usuário"</b> (Chrome novo exige). Depois feche a aba do DETRAN e clique em Consultar DETRAN de novo.<br>
            Se o DETRAN pedir login (gov.br), entre primeiro. A consulta continua esperando.`};
        detranDesenhar();
    }, 12000);
}

// ====================================================================== processamento
async function detranProcessarDados(d){

    const x = detranExec;
    if(x.dadosRecebidos) return;   // não processa duas vezes
    x.dadosRecebidos = true;
    x.aviso = null;

    if(detranNormAuto(d.placa) !== detranNormAuto(x.placa)){
        x.fase = 'erro';
        x.aviso = {tipo: 'danger', html: `O DETRAN devolveu a placa ${meEsc(d.placa)}, diferente da consultada (${meEsc(x.placa)}). Nada foi gravado.`};
        detranFinalizar();
        return;
    }

    const infracoes = d.infracoes || [];
    const debitos = d.debitos || [];
    x.resumo.encontradas = infracoes.length;
    x.resumo.boletos = debitos.filter(b => detranDigitos(b.linhaDigitavel)).length;
    detranLog(`Dossiê lido (gerado em ${meEsc(d.dataGeracao || '?')}): ${infracoes.length} infração(ões) em aberto, ${debitos.length} débito(s).`);

    // Base atual do sistema (todas as multas, para não duplicar pelo número do auto).
    const {data: multas, error} = await supabaseClient.from('multas').select('id, veiculo_id, numero_auto, registro_pg_detran, codigo_barras');
    if(error) throw new Error('não foi possível ler as multas do sistema: ' + error.message);

    const plano = detranPlanejar(x.veiculo.id, multas, {infracoes, debitos});
    x.plano = plano;

    plano.pagasOuAgendadas.forEach(p => detranLog(`${meEsc(p.multa.numero_auto)}: já está ${p.situacao === 'pago' ? 'PAGO' : 'AGENDADO'} no sistema - nada alterado.`, 'text-muted'));
    plano.jaComCodigo.forEach(p => detranLog(`${meEsc(p.multa.numero_auto)}: código de barras já estava gravado.`, 'text-muted'));
    plano.semBoleto.forEach(p => detranPendencia(`${meEsc(p.multa.numero_auto)}: débito sem linha digitável no DETRAN (boleto não disponível para emissão).`));
    plano.outroVeiculo.forEach(p => detranPendencia(`Auto ${meEsc(p.inf.numeroAuto)} aparece no DETRAN desta placa, mas está cadastrado no sistema em outro veículo (multa #${p.multa.id}) - não foi duplicado. Confira.`));
    plano.debitosSemMulta.forEach(db => detranPendencia(`Débito no DETRAN sem multa correspondente: ${meEsc(db.descricaoClasse || db.idDebito)} – R$ ${meFmtValor(db.valorAtualizado)}${db.vencido ? ' <b class="text-danger">(vencido)</b>' : ''}. Não foi gravado.`));

    // 1) códigos de barras
    for(const c of plano.codigos){
        const {error: e} = await supabaseClient.from('multas').update({codigo_barras: c.codigo}).eq('id', c.multa.id);
        if(e){
            detranPendencia(`Não foi possível gravar o código de barras de ${meEsc(c.multa.numero_auto)}: ${meEsc(e.message)}`);
        } else {
            x.resumo.codigos++;
            detranLog(`${meEsc(c.multa.numero_auto)}: código de barras ${c.anterior ? 'atualizado (boleto novo)' : 'inserido'} - ícone vermelho.`, 'text-success');
        }
    }

    // 2) infrações novas
    const hoje = meDataLocalIso();
    for(const n of plano.novas){
        const registro = detranRegistroNovaMulta(x.veiculo.id, n, hoje);
        const item = {registro, numeroAuto: n.inf.numeroAuto, id: null};
        x.novas.push(item);
        // Confere de novo no banco logo antes de inserir (outra aba/usuário).
        const {data: ja} = await supabaseClient.from('multas').select('id, numero_auto');
        const existente = (ja || []).find(m => detranNormAuto(m.numero_auto) === detranNormAuto(registro.numero_auto));
        if(existente){
            item.erro = 'já cadastrada (#' + existente.id + ')';
            detranPendencia(`Auto ${meEsc(registro.numero_auto)} já estava cadastrado (multa #${existente.id}) - não foi duplicado.`);
            continue;
        }
        const {data: ins, error: e} = await supabaseClient.from('multas').insert(registro).select('id').single();
        if(e){
            item.erro = e.message;
            detranPendencia(`Não foi possível cadastrar ${meEsc(registro.numero_auto)}: ${meEsc(e.message)}`);
            continue;
        }
        item.id = ins.id;
        x.resumo.novas++;
        if(registro.codigo_barras) x.resumo.codigos++;
        detranLog(`Infração nova ${meEsc(registro.numero_auto)} cadastrada (multa #${ins.id})${registro.codigo_barras ? ' com código de barras' : ''}${detranEhDnit(registro.orgao_autuador) ? ' - órgão 300 (DNIT)' : ''}.`, 'text-success');
        if(!registro.data_limite_defesa) detranPendencia(`${meEsc(registro.numero_auto)}: o DETRAN não informou a data limite de defesa/indicação.`);
    }

    if(x.resumo.codigos || x.resumo.novas) await carregar();

    // 3) PDFs das novas
    const paraBaixar = x.novas.filter(n => n.id);
    if(paraBaixar.length === 0){
        detranLog(plano.novas.length ? 'Nenhuma infração nova foi gravada.' : 'Nenhuma infração nova no DETRAN.');
        detranFinalizar();
        return;
    }
    x.fase = 'baixando';
    x.pdfsEsperados = paraBaixar.length;
    detranLog(`Baixando ${paraBaixar.length} PDF(s) de infração no DETRAN...`);
    detranEnviar({tipo: 'baixar', autos: paraBaixar.map(n => n.numeroAuto)});
    clearTimeout(x.timerPdfs);
    x.timerPdfs = setTimeout(() => {
        if(x !== detranExec || x.fase !== 'baixando') return;
        x.novas.filter(n => n.id && !n.pdf && !n.pdfErro).forEach(n => {
            n.pdfErro = 'tempo esgotado';
            detranPendencia(`${meEsc(n.registro.numero_auto)}: o PDF não chegou do DETRAN (tempo esgotado). Anexe manualmente pelo clipe.`);
        });
        detranDepoisDosPdfs();
    }, 30000 + 50000 * paraBaixar.length);
}

function detranReceberPdf(d){
    const x = detranExec;
    const item = x.novas.find(n => detranNormAuto(n.numeroAuto) === detranNormAuto(d.numeroAuto));
    if(!item) return;
    if(!d.ok || !d.buffer){
        item.pdfErro = d.erro || 'PDF não encontrado';
        detranPendencia(`${meEsc(item.registro.numero_auto)}: não foi possível baixar o PDF da infração no DETRAN (${meEsc(item.pdfErro)}). Anexe manualmente pelo clipe.`);
        detranDesenhar();
        return;
    }
    const cab = new Uint8Array(d.buffer.slice(0, 5));
    if(!arquivoEhPdf(cab)){
        item.pdfErro = 'o arquivo recebido não é PDF';
        detranPendencia(`${meEsc(item.registro.numero_auto)}: o DETRAN não devolveu um PDF válido.`);
        detranDesenhar();
        return;
    }
    const nome = d.nome || `ait_${x.placa}_${detranNormAuto(d.numeroAuto)}.pdf`;
    item.pdf = new File([d.buffer], nome, {type: 'application/pdf'});
    detranLog(`PDF de ${meEsc(item.registro.numero_auto)} recebido (${fmtTamanho(item.pdf.size)}).`);
}

async function detranDepoisDosPdfs(){
    const x = detranExec;
    if(x.fase !== 'baixando') return;
    detranEnviar({tipo: 'encerrar'});
    const comPdf = x.novas.filter(n => n.id && n.pdf && !n.anexado);
    if(comPdf.length && googleToken && googleToken.expira_em > Date.now() + 60000){
        await detranAnexarPdfs();
    } else if(comPdf.length){
        x.fase = 'aguardando-anexo';
        x.aviso = {tipo: 'info', html: 'Para anexar os PDFs no clipe é preciso entrar na conta Google da Alugar (alugarveiculos@gmail.com). Clique no botão azul abaixo.'};
        detranDesenhar();
    } else {
        detranPassarParaEmails();
    }
}

// Anexa os PDFs baixados no clipe de cada multa nova (Drive + multas_anexos).
async function detranAnexarPdfs(){
    const x = detranExec;
    try {
        await obterTokenGoogle();   // primeiro passo, ainda dentro do clique
    } catch(e){
        x.aviso = {tipo: 'danger', html: 'Não foi possível entrar no Google: ' + meEsc(e.message)};
        detranDesenhar();
        return;
    }
    x.fase = 'anexando';
    x.aviso = null;
    detranDesenhar();
    for(const n of x.novas.filter(n => n.id && n.pdf && !n.anexado)){
        try {
            const {data: ja} = await supabaseClient.from('multas_anexos').select('id').eq('multa_id', n.id).eq('tipo', 'auto');
            if((ja || []).length){ n.anexado = true; continue; }
            const multa = multaPorId(n.id) || {id: n.id, numero_auto: n.registro.numero_auto, veiculos: {placa: x.placa}};
            const up = await driveEnviarPdf(n.pdf, nomeNoDrive(multa, 'auto', n.pdf.name));
            const {error} = await supabaseClient.from('multas_anexos').insert({
                multa_id: n.id, tipo: 'auto', nome_arquivo: n.pdf.name, tamanho: n.pdf.size,
                drive_file_id: up.id, usuario: localStorage.getItem('usuarioLogado') || null
            });
            if(error){
                try { await driveLixeira(up.id); } catch(e){}
                throw new Error(error.message);
            }
            n.anexado = true;
            x.resumo.anexos++;
            detranLog(`PDF anexado no clipe da multa #${n.id} (${meEsc(n.registro.numero_auto)}).`, 'text-success');
        } catch(e){
            detranPendencia(`${meEsc(n.registro.numero_auto)}: PDF não anexado (${meEsc(e.message)}). Anexe manualmente pelo clipe.`);
        }
    }
    await recarregarAnexosEmails();
    detranPassarParaEmails();
}

function detranPassarParaEmails(){
    const x = detranExec;
    const pendentes = x.novas.filter(n => n.id && !n.emailEnviado && !(emailsPorMulta.get(n.id) || []).length);
    if(pendentes.length === 0){
        detranFinalizar();
        return;
    }
    x.fase = 'aguardando-email';
    x.aviso = {tipo: 'info', html: `Infrações novas cadastradas. Clique em <b>Preparar e-mail</b>: abre a janela de e-mail já existente (destinatário = empresa responsável na data da infração, PDF + requerimento ${'anexados'}). Confira e clique em <b>ENVIAR E-MAIL</b> em cada uma.`};
    detranRegistrarResumo();
    detranDesenhar();
}

// Abre, uma por vez, a janela de e-mail de cada infração nova.
function detranIniciarEmails(){
    const x = detranExec;
    x.filaEmails = x.novas.filter(n => n.id && !n.emailEnviado && !(emailsPorMulta.get(n.id) || []).length).map(n => n.id);
    detranProximoEmail();
}

function detranAbrirEmail(multaId){
    const x = detranExec;
    if((emailsPorMulta.get(multaId) || []).length){
        alert('O e-mail desta multa já foi enviado (veja o histórico no envelope verde). Não será enviado de novo.');
        return;
    }
    x.filaEmails = [multaId];
    detranProximoEmail();
}

function detranProximoEmail(){
    const x = detranExec;
    const id = (x.filaEmails || []).shift();
    const elDetran = document.getElementById('modalConsultaDetran');
    if(id == null){
        mostrarModal(elDetran);
        detranVerificarEmails();
        return;
    }
    const m = multaPorId(id);
    if(!m || (emailsPorMulta.get(id) || []).length){ detranProximoEmail(); return; }
    const tipo = detranEhDnit(m.orgao_autuador) ? 'dnit' : 'infracao';
    const abrir = () => {
        prepararEmail([id], undefined, {[id]: tipo});
        const elEmail = document.getElementById('modalEmailMulta');
        if(!elEmail){ detranProximoEmail(); return; }
        elEmail.addEventListener('hidden.bs.modal', async () => {
            // registrarEnvio fecha a janela antes de recarregar o histórico:
            // relê aqui para saber se o Gmail confirmou o envio.
            await new Promise(r => setTimeout(r, 800));
            try { await carregarDadosAnexosEmails(); } catch(e){}
            detranVerificarEmails(false);
            detranProximoEmail();
        }, {once: true});
    };
    if(elDetran && elDetran.classList.contains('show')){
        elDetran.addEventListener('hidden.bs.modal', abrir, {once: true});
        esconderModal(elDetran);
    } else {
        abrir();
    }
}

// Conta os e-mails enviados (registrados pela função já existente, só depois
// da confirmação do Gmail) e grava data/hora no resumo.
function detranVerificarEmails(redesenhar){
    const x = detranExec;
    x.novas.forEach(n => {
        if(!n.id || n.emailEnviado) return;
        const envios = emailsPorMulta.get(n.id) || [];
        if(envios.length){
            n.emailEnviado = envios[0].enviado_em;
            x.resumo.emails++;
            detranLog(`E-mail da multa #${n.id} enviado em ${meEsc(detranHoraBr(new Date(envios[0].enviado_em)))} (Data Email gravada).`, 'text-success');
        }
    });
    const faltam = x.novas.filter(n => n.id && !n.emailEnviado);
    if(faltam.length === 0){
        detranFinalizar();
    } else if(redesenhar !== false){
        x.fase = 'aguardando-email';
        detranRegistrarResumo();
        detranDesenhar();
    }
}

function detranRegistrarResumo(){
    const x = detranExec;
    x.resumo.em = x.resumo.em || new Date().toISOString();
    try {
        localStorage.setItem('alugarDetranUltima:' + x.placa, JSON.stringify({em: x.resumo.em, resumo: Object.assign({}, x.resumo, {pendencias: x.resumo.pendencias.length})}));
    } catch(e){}
    detranAtualizarBotao();
}

function detranFinalizar(){
    const x = detranExec;
    clearInterval(x.timerPing);
    clearTimeout(x.timerAviso);
    if(x.fase !== 'erro') x.fase = 'fim';
    const semEmail = x.novas.filter(n => n.id && !n.emailEnviado);
    semEmail.forEach(n => {
        const txt = `${meEsc(n.registro.numero_auto)}: e-mail ainda não enviado (use o envelope na linha da multa #${n.id}).`;
        if(!x.resumo.pendencias.includes(txt)) x.resumo.pendencias.push(txt);
    });
    detranRegistrarResumo();
    if(x.fase === 'fim'){
        x.aviso = x.aviso && x.aviso.tipo === 'danger' ? x.aviso : {tipo: 'success', html: 'Consulta concluída. Nenhum pagamento foi feito; multas PAGO/AGENDADO não foram alteradas.'};
    }
    detranLog('Consulta finalizada.');
    detranEnviar({tipo: 'encerrar'});
}

// Exporta as funções puras para os testes em Node (no navegador não faz nada).
if(typeof module !== 'undefined' && module.exports){
    module.exports = {detranNormAuto, detranDigitos, detranOrgaoDaInfracao, detranCodigoInfracao, detranEhDnit, detranDebitoDoAuto,
        detranSituacaoPg, detranPlanejar, detranRegistroNovaMulta, detranAssuntoComDnit, detranPlacaLiberada};
}
