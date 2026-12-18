// ==UserScript==
// @name         Alugar - Ponte DETRAN
// @namespace    https://sergiolopesaguiar.github.io/alugar/
// @version      1.7.2
// @description  Liga o botão "Consultar DETRAN" da tela Multas do Sistema Alugar ao Dossiê do Veículo do DETRAN/SC. Só age quando a janela foi aberta pelo sistema.
// @match        https://servicos.detran.sc.gov.br/*
// @grant        none
// @run-at       document-idle
// @updateURL    https://sergiolopesaguiar.github.io/alugar/detran-ponte.user.js
// @downloadURL  https://sergiolopesaguiar.github.io/alugar/detran-ponte.user.js
// ==/UserScript==

// Como funciona:
// - A tela Multas abre esta janela e manda {tipo:'consultar', placa, renavam}.
// - Este script preenche a consulta do Dossiê, espera o resultado, lê os
//   dados (infrações em aberto e débitos com a linha digitável) direto do
//   componente da página e devolve para a tela Multas.
// - Se a tela pedir os PDFs, clica em "Baixar" de cada infração, captura o
//   arquivo (sem salvar na pasta Downloads) e devolve.
// - Se a tela pedir os boletos (2026-12-18), clica em "Baixar Boleto" de cada
//   débito pendente (mesmo mecanismo de captura) e devolve.
// - Só conversa com https://sergiolopesaguiar.github.io (origem conferida nos
//   dois sentidos). Não faz login, não resolve CAPTCHA, não paga nada.

(function(){
    'use strict';

    // Pode ser carregado pelo Tampermonkey OU pelo favorito "Ponte DETRAN"
    // (mesmo arquivo): roda uma vez só por página.
    if(window.__alugarPonteDetran) return;
    window.__alugarPonteDetran = true;

    const SISTEMA = 'https://sergiolopesaguiar.github.io';
    const CANAL = 'alugar-detran';
    const CHAVE = 'alugarDetranPedido';
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    let pedido = null;
    try { pedido = JSON.parse(sessionStorage.getItem(CHAVE) || 'null'); } catch(e){}
    let rodando = false;

    function salvarPedido(){
        if(pedido) sessionStorage.setItem(CHAVE, JSON.stringify(pedido));
        else sessionStorage.removeItem(CHAVE);
    }

    function enviar(msg, transferir){
        if(!window.opener || !pedido) return false;
        try {
            window.opener.postMessage(Object.assign({canal: CANAL, id: pedido.id}, msg), SISTEMA, transferir || []);
            return true;
        } catch(e){ return false; }
    }

    // --------------------------------------------------------------- faixa de aviso
    function faixa(texto, cor){
        let el = document.getElementById('alugarDetranFaixa');
        if(!el){
            el = document.createElement('div');
            el.id = 'alugarDetranFaixa';
            el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:8px 14px;font:14px Arial,sans-serif;color:#fff;box-shadow:0 -2px 6px rgba(0,0,0,.3)';
            document.body.appendChild(el);
        }
        el.style.background = cor || '#0d6efd';
        el.textContent = 'Sistema Alugar: ' + texto;
    }

    function status(texto){
        faixa(texto);
        enviar({tipo: 'status', texto});
    }

    // --------------------------------------------------------------- captura de download
    // O portal baixa os PDFs criando um link blob: e chamando .click(). Durante
    // a captura, o link é lido aqui e o download para a pasta é suprimido.
    let capturar = null;
    const clickOriginal = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function(){
        if(capturar && /^(blob:|data:)/.test(String(this.href))){
            const fn = capturar; capturar = null;
            fn({href: this.href, nome: this.download || ''});
            return;
        }
        return clickOriginal.apply(this, arguments);
    };

    // --------------------------------------------------------------- leitura da página
    function telaDeLogin(){
        const t = (document.body && document.body.innerText) || '';
        return /\/login/.test(location.pathname) || /ACESSAR VIA GOV\.?BR/i.test(t);
    }

    function resultadoVue(){
        for(const el of document.querySelectorAll('section, div')){
            const vm = el.__vue__;
            if(vm && vm.$data && vm.$data.resultData) return vm.$data.resultData;
        }
        return null;
    }

    function setVal(el, val){
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', {bubbles: true}));
        el.dispatchEvent(new Event('change', {bubbles: true}));
    }

    // Campos visíveis da consulta (a página tem um input escondido de token).
    function camposConsulta(){
        return [...document.querySelectorAll('input')].filter(i => i.type !== 'hidden' && i.offsetParent !== null);
    }

    // Volta para a tela de consulta SEM recarregar a página (assim o script
    // carregado pelo favorito continua ativo entre uma placa e outra).
    async function irParaConsulta(){
        let router = null;
        for(const el of document.querySelectorAll('*')){ if(el.__vue__ && el.__vue__.$router){ router = el.__vue__.$router; break; } }
        if(!router){ location.href = '/consulta-dossie-veiculo'; return false; }
        for(let i = 0; i < 4 && location.pathname !== '/consulta-dossie-veiculo'; i++){
            try { await router.push('/consulta-dossie-veiculo'); } catch(e){}
            await sleep(2000);
        }
        return location.pathname === '/consulta-dossie-veiculo';
    }

    function textoProtegido(){
        return /est[aá] protegido/i.test((document.body && document.body.innerText) || '');
    }

    // Erro imediato do DETRAN quando a placa/renavam não existe na base de SC
    // (ex.: veículo registrado em outro estado). Aparece como faixa vermelha
    // na própria tela de consulta, sem nunca abrir o dossiê - sem isso, o
    // sistema só percebia depois de 2 minutos de timeout genérico.
    function textoNaoEncontradoSC(){
        return /não encontrado.{0,40}base estadual de santa catarina/i.test((document.body && document.body.innerText) || '');
    }

    function limpar(o, campos){
        const r = {};
        campos.forEach(c => { if(o[c] !== undefined) r[c] = o[c]; });
        return r;
    }

    // --------------------------------------------------------------- consulta
    async function consultar(){
        if(rodando || !pedido) return;
        rodando = true;
        // Se o sistema mandar outra placa no meio desta consulta, esta para e a
        // nova começa (nada desta execução é enviado com o pedido novo).
        const meu = pedido;
        const vivo = () => pedido === meu;
        const enviarMeu = (msg, tr) => vivo() && enviar(msg, tr);
        try {
            if(telaDeLogin()){
                faixa('faça o login no DETRAN (gov.br). A consulta da placa ' + pedido.placa + ' continua depois do login.', '#fd7e14');
                enviarMeu({tipo: 'login'});
                return;
            }

            // Já está no dossiê desta placa?
            let rd = location.pathname === '/dossie-completo' ? resultadoVue() : null;
            if(!rd || String(rd.placa || '').toUpperCase() !== pedido.placa){
                if(location.pathname !== '/consulta-dossie-veiculo'){
                    status('abrindo a consulta do dossiê...');
                    if(!(await irParaConsulta())) return;
                }
                status('consultando a placa ' + pedido.placa + '...');
                let ok = false;
                for(let tentativa = 0; tentativa < 2 && !ok; tentativa++){
                    for(let i = 0; i < 10; i++){
                        if(!vivo()) return;
                        if(location.pathname === '/dossie-completo'){ ok = true; break; }
                        if(telaDeLogin()){ enviarMeu({tipo: 'login'}); faixa('faça o login no DETRAN (gov.br).', '#fd7e14'); return; }
                        if(textoProtegido()){
                            enviarMeu({tipo: 'erro', texto: 'O DETRAN informou que o veículo ' + pedido.placa + ' está protegido (consulta bloqueada pelo proprietário). É preciso o proprietário liberar junto ao DETRAN.'});
                            faixa('veículo protegido - consulta bloqueada.', '#dc3545');
                            pedido = null; salvarPedido();
                            return;
                        }
                        if(textoNaoEncontradoSC()){
                            enviarMeu({tipo: 'erro', texto: 'NÃO REGISTRADO EM SC: o DETRAN/SC não encontrou a placa ' + pedido.placa + ' na base estadual (veículo não encontrado com os dados informados). Provavelmente não é um veículo registrado em Santa Catarina.'});
                            faixa('placa ' + pedido.placa + ' não encontrada na base de SC.', '#dc3545');
                            pedido = null; salvarPedido();
                            return;
                        }
                        const inputs = camposConsulta();
                        if(inputs.length >= 2){
                            setVal(inputs[0], pedido.placa);
                            setVal(inputs[1], pedido.renavam);
                            const btn = [...document.querySelectorAll('button')].find(b => /Consultar Dossi/i.test(b.textContent));
                            if(btn && i % 3 === 0) btn.click();
                        }
                        await sleep(3000);
                    }
                }
                if(!ok){
                    faixa('o DETRAN não devolveu o dossiê. Se apareceu CAPTCHA/confirmação, resolva e clique em Consultar DETRAN de novo no sistema.', '#dc3545');
                    enviarMeu({tipo: 'erro', texto: 'O DETRAN não devolveu o dossiê da placa ' + pedido.placa + ' (instabilidade, CAPTCHA ou confirmação de segurança). Resolva na janela do DETRAN, se houver algo pedindo ação, e clique em Consultar DETRAN de novo.'});
                    return;
                }
                for(let i = 0; i < 15; i++){
                    if(!vivo()) return;
                    rd = resultadoVue();
                    if(rd && String(rd.placa || '').toUpperCase() === pedido.placa) break;
                    await sleep(1000);
                }
            }
            if(!rd){
                enviarMeu({tipo: 'erro', texto: 'O dossiê abriu, mas não foi possível ler os dados da página (o portal do DETRAN pode ter mudado).'});
                return;
            }
            if(String(rd.placa || '').toUpperCase() !== pedido.placa){
                enviarMeu({tipo: 'erro', texto: 'O dossiê aberto é de outra placa (' + rd.placa + ').'});
                return;
            }

            const camposInf = ['idAutoInfracao', 'numeroAuto', 'descricao', 'dataHoraAutuacao', 'localInfracao', 'valor', 'situacao', 'status', 'protocolo', 'dataLimiteDefesa', 'prazoDefesaExpirado'];
            const camposDeb = ['idDebito', 'descricaoClasse', 'dataVencimentoOriginal', 'valorAtualizado', 'linhaDigitavel', 'emiteGuia', 'exercicio', 'vencido'];
            const infracoes = (rd.infracoes || []).map(i => limpar(i, camposInf));
            // Histórico: só o que está "Em aberto" (pagas, canceladas, advertidas,
            // justificadas e de outra jurisdição não geram cadastro novo).
            (rd.historicoInfracoes || []).forEach(h => {
                if(!/aberto/i.test(String(h.status || ''))) return;
                if(infracoes.some(i => String(i.numeroAuto).trim() === String(h.numeroAuto).trim())) return;
                infracoes.push(limpar(h, camposInf));
            });
            const gerado = ((document.body.innerText || '').match(/Dossi[eê] gerado em:\s*([0-9/ :]+)/) || [])[1] || '';
            if(!vivo()) return;
            pedido.fase = 'dados';
            salvarPedido();
            status('dossiê lido - enviando para o sistema.');
            enviarMeu({tipo: 'dados', placa: rd.placa, dataGeracao: gerado.trim(), infracoes, debitos: (rd.debitos || []).map(d => limpar(d, camposDeb))});
        } catch(e){
            enviarMeu({tipo: 'erro', texto: 'Erro na janela do DETRAN: ' + e.message});
        } finally {
            rodando = false;
            if(pedido && !vivo() && pedido.fase === 'consultando') consultar();
        }
    }

    // --------------------------------------------------------------- PDFs
    function acharBotaoBaixar(numeroAuto){
        const alvo = String(numeroAuto).trim();
        const folhas = [...document.querySelectorAll('body *')].filter(e => e.children.length === 0 && e.textContent.trim() === alvo);
        for(const folha of folhas){
            let no = folha;
            for(let i = 0; i < 8 && no; i++){
                no = no.parentElement;
                if(!no) break;
                const b = [...no.querySelectorAll('button')].find(x => x.textContent.trim().toUpperCase() === 'BAIXAR');
                if(b) return b;
            }
        }
        return null;
    }

    // Infração que só aparece no histórico: abre "Ver histórico de infrações"
    // e passa as páginas até achar o número do auto.
    async function acharBotaoBaixarNoHistorico(numeroAuto){
        let b = acharBotaoBaixar(numeroAuto);
        if(b) return b;
        const hist = [...document.querySelectorAll('button')].find(x => /hist[oó]rico de infra/i.test(x.textContent));
        if(!hist) return null;
        hist.click();
        await sleep(2500);
        for(let i = 0; i < 25; i++){
            b = acharBotaoBaixar(numeroAuto);
            if(b) return b;
            const proximos = [...document.querySelectorAll('button.botao-paginacao')].filter((x, k) => k % 2 === 1 && !x.disabled);
            if(!proximos.length) break;
            proximos[proximos.length - 1].click();
            await sleep(800);
        }
        return acharBotaoBaixar(numeroAuto);
    }

    async function baixarPdfs(autos){
        for(const auto of autos){
            try {
                const btn = await acharBotaoBaixarNoHistorico(auto);
                if(!btn) throw new Error('botão Baixar não encontrado no dossiê');
                status('baixando o PDF da infração ' + String(auto).trim() + '...');
                // O portal às vezes ignora o 1º clique em "Baixar" logo depois
                // que o dossiê abre: tenta até 3 vezes.
                let capt = null;
                for(let tentativa = 1; tentativa <= 3 && !capt; tentativa++){
                    capt = await new Promise(ok => {
                        const t = setTimeout(() => { capturar = null; ok(null); }, 15000);
                        capturar = r => { clearTimeout(t); ok(r); };
                        (acharBotaoBaixar(auto) || btn).click();
                    });
                    if(!capt && tentativa < 3) status('o DETRAN não respondeu - tentando de novo (' + (tentativa + 1) + '/3)...');
                }
                if(!capt) throw new Error('o DETRAN não gerou o PDF (3 tentativas)');
                const blob = await fetch(capt.href).then(r => r.blob());
                const buffer = await blob.arrayBuffer();
                enviar({tipo: 'pdf', ok: true, numeroAuto: auto, nome: capt.nome, buffer}, [buffer]);
            } catch(e){
                enviar({tipo: 'pdf', ok: false, numeroAuto: auto, erro: e.message});
            }
            await sleep(1500);
        }
        enviar({tipo: 'pdfs-fim'});
        faixa('consulta concluída - pode fechar esta janela ou voltar ao sistema.', '#198754');
    }

    // --------------------------------------------------------------- boletos
    // Diferente do PDF da infração (achado pelo número do auto, que aparece
    // como texto na folha), o débito é achado pelo botão "Baixar Boleto" perto
    // dele. Achado em 2026-12-18 (28 de 30 boletos falhando com "botão não
    // encontrado" quando o dossiê tem MAIS DE UM débito): a tela nunca mostra
    // a linha digitável nem o idDebito como texto (o bloco mostra literalmente
    // "COPIAR LINHA DIGITÁVEL Não disponível" - o valor só existe via clique/
    // clipboard), então casar por esses dois campos nunca batia e a consulta
    // caía sempre no "não encontrado" assim que havia 2+ débitos na tela. O
    // campo que REALMENTE aparece visível perto do botão é a descricaoClasse
    // (ex.: "SIE-008785-55290473N-5002") - é por ela que a casagem deve ser
    // feita. Com um só botão "Baixar Boleto" na tela (caso comum: 1 débito
    // pendente), usa ele direto, sem precisar casar texto.
    function botoesBaixarBoleto(){
        return [...document.querySelectorAll('button')].filter(b => /BAIXAR\s*BOLETO/i.test(b.textContent));
    }

    // Achado em 2026-12-18 (teste real, QAZ0C01): subindo até 10 níveis de
    // ancestral, a partir do 2º nível o container já engloba a LISTA INTEIRA
    // de débitos (".lista-debitos"), onde o texto de TODOS os débitos aparece
    // junto - então, para o 2º débito em diante, a descricaoClasse batia
    // nesse ancestral comum e a função sempre devolvia o 1º botão da tela
    // (os dois débitos acabavam usando o mesmo botão). Por isso agora recebe
    // a lista completa de débitos e para de subir assim que o ancestral já
    // mistura a descricaoClasse de OUTRO débito (achou um nível amplo demais).
    function acharBotaoBoleto(deb, todosDebitos){
        const botoes = botoesBaixarBoleto();
        if(botoes.length === 0) return null;
        if(botoes.length === 1) return botoes[0];
        const descAlvo = String(deb.descricaoClasse || '').trim();
        const linhaAlvo = String(deb.linhaDigitavel || '').replace(/\D/g, '');
        const idAlvo = String(deb.idDebito || '').trim();
        const outras = (todosDebitos || []).filter(d => d !== deb).map(d => String(d.descricaoClasse || '').trim()).filter(Boolean);
        for(const b of botoes){
            let no = b;
            for(let i = 0; i < 10 && no; i++){
                no = no.parentElement;
                if(!no) break;
                const texto = no.textContent || '';
                if(outras.some(o => texto.includes(o))) break;
                const digitos = texto.replace(/\D/g, '');
                if((descAlvo && texto.includes(descAlvo)) || (linhaAlvo && digitos.includes(linhaAlvo)) || (idAlvo && texto.includes(idAlvo))) return b;
            }
        }
        return null;
    }

    // Achado em 2026-12-18 (teste real): logo depois do "dados" ser enviado,
    // às vezes o botão ainda não existe no DOM (a tela acabou de montar a
    // seção de débitos) - um teste manual 1-2s depois, na mesma página,
    // sempre achava. Por isso espera até 5s (10 tentativas de 500ms) antes de
    // desistir, em vez de checar só uma vez.
    async function esperarBotaoBoleto(deb, todosDebitos){
        for(let i = 0; i < 10; i++){
            const b = acharBotaoBoleto(deb, todosDebitos);
            if(b) return b;
            await sleep(500);
        }
        return null;
    }

    async function baixarBoletos(debitos){
        for(const deb of debitos){
            try {
                const btn = await esperarBotaoBoleto(deb, debitos);
                if(!btn) throw new Error('botão "Baixar Boleto" não encontrado no dossiê (' + botoesBaixarBoleto().length + ' botão(ões) na tela)');
                status('baixando o boleto do débito...');
                let capt = null;
                for(let tentativa = 1; tentativa <= 3 && !capt; tentativa++){
                    capt = await new Promise(ok => {
                        const t = setTimeout(() => { capturar = null; ok(null); }, 15000);
                        capturar = r => { clearTimeout(t); ok(r); };
                        (acharBotaoBoleto(deb, debitos) || btn).click();
                    });
                    if(!capt && tentativa < 3) status('o DETRAN não respondeu - tentando de novo (' + (tentativa + 1) + '/3)...');
                }
                if(!capt) throw new Error('o DETRAN não gerou o boleto (3 tentativas)');
                const blob = await fetch(capt.href).then(r => r.blob());
                const buffer = await blob.arrayBuffer();
                enviar({tipo: 'boleto', ok: true, idDebito: deb.idDebito, linhaDigitavel: deb.linhaDigitavel, nome: capt.nome, buffer}, [buffer]);
            } catch(e){
                enviar({tipo: 'boleto', ok: false, idDebito: deb.idDebito, linhaDigitavel: deb.linhaDigitavel, erro: e.message});
            }
            await sleep(1500);
        }
        enviar({tipo: 'boletos-fim'});
        faixa('consulta concluída - pode fechar esta janela ou voltar ao sistema.', '#198754');
    }

    // --------------------------------------------------------------- mensagens do sistema
    window.addEventListener('message', e => {
        if(e.origin !== SISTEMA) return;
        const d = e.data;
        if(!d || d.canal !== CANAL || !d.id) return;
        if(d.tipo === 'consultar'){
            const novo = !pedido || pedido.id !== d.id;
            if(novo){
                pedido = {id: d.id, placa: String(d.placa || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), renavam: String(d.renavam || '').replace(/\D/g, ''), fase: 'consultando'};
                salvarPedido();
            }
            enviar({tipo: 'ack'});
            if(novo || pedido.fase === 'consultando') consultar();
        } else if(pedido && d.id === pedido.id && d.tipo === 'baixar'){
            baixarPdfs(d.autos || []);
        } else if(pedido && d.id === pedido.id && d.tipo === 'baixar-boletos'){
            baixarBoletos(d.debitos || []);
        } else if(pedido && d.id === pedido.id && d.tipo === 'encerrar'){
            pedido = null;
            salvarPedido();
        }
    });

    // Recarregou a página no meio da consulta (ex.: voltou do login): continua.
    if(pedido && pedido.fase === 'consultando'){
        if(window.opener){
            enviar({tipo: 'ack'});
            consultar();
        } else {
            faixa('login feito. Volte ao sistema e clique em Consultar DETRAN de novo para terminar a consulta da placa ' + pedido.placa + '.', '#fd7e14');
        }
    }
})();
