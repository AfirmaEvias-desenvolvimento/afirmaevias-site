// Trabalhe conosco (01/12/2026). Sem dependência; a página funciona sem este arquivo (filtro por GET e formulário enviado
// direto ao RH, que responde 303 de volta). Com ele:
//  - o filtro de vagas age na hora, sem recarregar;
//  - o campo de cargo sugere só os cargos da área escolhida;
//  - a candidatura vai ao RH por fetch (CORS liberado no RH só para o site, sem cookie) e a resposta aparece no próprio
//    formulário. Nada da resposta do servidor entra como HTML: só textContent.
// A CSP fecha script-src e style-src em 'self': nada de atributo style nem de script inline.

(function () {
  function recurso(nome, iniciar) {
    try {
      iniciar();
    } catch (erro) {
      console.error('[carreiras] ' + nome + ':', erro);
    }
  }

  // ------------------------------------------------------------ filtro das vagas
  recurso('filtro', function () {
    var form = document.querySelector('[data-filtro-vagas]');
    var lista = document.querySelector('[data-lista-vagas]');
    if (!form || !lista) return;
    form.classList.add('is-dinamico');
    var itens = Array.prototype.slice.call(lista.querySelectorAll('li'));
    var contagem = document.querySelector('[data-contagem]');
    var vazio = document.querySelector('[data-vazio]');

    function aplicar() {
      var area = form.elements.area.value;
      var local = form.elements.local.value;
      var n = 0;
      itens.forEach(function (li) {
        var ok = (!area || li.dataset.area === area) && (!local || li.dataset.local === local);
        li.hidden = !ok;
        if (ok) n++;
      });
      if (contagem) contagem.textContent = (n === 1 ? '1 vaga' : n + ' vagas') + (n !== itens.length ? ' com esse filtro' : '');
      if (vazio) vazio.hidden = n > 0;
      var params = new URLSearchParams();
      if (area) params.set('area', area);
      if (local) params.set('local', local);
      var qs = params.toString();
      history.replaceState(null, '', '/trabalhe-conosco' + (qs ? '?' + qs : '') + '#vagas');
    }
    form.addEventListener('change', aplicar);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      aplicar();
    });
    var limpar = document.querySelector('[data-limpar-filtro]');
    if (limpar)
      limpar.addEventListener('click', function (e) {
        e.preventDefault();
        form.elements.area.value = '';
        form.elements.local.value = '';
        aplicar();
      });
  });

  // ------------------------------------------------------------ cargos sugeridos pela área
  recurso('cargos', function () {
    var area = document.querySelector('[data-area-banco]');
    var lista = document.getElementById('cand-cargos');
    if (!area || !lista) return;
    area.addEventListener('change', function () {
      var opcao = area.options[area.selectedIndex];
      var cargos = [];
      try {
        cargos = JSON.parse((opcao && opcao.dataset.cargos) || '[]');
      } catch (e) {
        cargos = [];
      }
      while (lista.firstChild) lista.removeChild(lista.firstChild);
      cargos.forEach(function (c) {
        var o = document.createElement('option');
        o.value = String(c);
        lista.appendChild(o);
      });
    });
  });

  // ------------------------------------------------------------ envio da candidatura
  var CAMPOS = ['area', 'cargo', 'nome', 'email', 'telefone', 'cidade', 'uf', 'linkedin', 'curriculo', 'aceite'];
  var inicio = Date.now();

  function limparErros(form) {
    form.querySelectorAll('[aria-invalid="true"]').forEach(function (el) {
      el.removeAttribute('aria-invalid');
    });
    form.querySelectorAll('.campo__ajuda--erro[data-erro-servidor]').forEach(function (el) {
      el.remove();
    });
  }

  function mostrarErro(form, mensagem, campos) {
    var alerta = form.querySelector('.formulario__erro');
    alerta.textContent = '';
    var p = document.createElement('p');
    p.textContent = mensagem;
    alerta.appendChild(p);
    alerta.hidden = false;
    if (campos && typeof campos === 'object') {
      CAMPOS.forEach(function (nome) {
        if (typeof campos[nome] !== 'string') return;
        var el = form.elements[nome];
        if (!el || !el.closest) return;
        el.setAttribute('aria-invalid', 'true');
        var dica = document.createElement('span');
        dica.className = 'campo__ajuda campo__ajuda--erro';
        dica.setAttribute('data-erro-servidor', '');
        dica.textContent = campos[nome];
        var rotulo = el.closest('label') || el.parentNode;
        rotulo.appendChild(dica);
      });
    }
    alerta.focus();
  }

  function mostrarSucesso(form, mensagem) {
    var painel = document.createElement('div');
    painel.className = 'painel-sucesso painel-sucesso--claro';
    painel.setAttribute('role', 'status');
    painel.setAttribute('tabindex', '-1');
    var etiqueta = document.createElement('p');
    etiqueta.className = 'painel-sucesso__etiqueta';
    etiqueta.textContent = form.dataset.tipo === 'vaga' ? 'Candidatura recebida' : 'Cadastro recebido';
    var texto = document.createElement('p');
    texto.textContent = mensagem;
    var voltar = document.createElement('a');
    voltar.className = 'botao botao--escuro';
    voltar.href = '/trabalhe-conosco';
    voltar.textContent = 'Voltar para o Trabalhe conosco';
    painel.appendChild(etiqueta);
    painel.appendChild(texto);
    painel.appendChild(voltar);
    form.replaceWith(painel);
    painel.focus();
  }

  recurso('candidatura', function () {
    document.querySelectorAll('form[data-candidatura]').forEach(function (form) {
      form.addEventListener('submit', function (evento) {
        evento.preventDefault();
        var botao = form.querySelector('[data-enviar]');
        var rotulo = botao.textContent;
        limparErros(form);
        form.querySelector('.formulario__erro').hidden = true;
        var dados = new FormData(form);
        dados.set('tempo_ms', String(Date.now() - inicio));
        botao.disabled = true;
        botao.textContent = 'Enviando…';
        fetch(form.action, { method: 'POST', body: dados, headers: { Accept: 'application/json' }, credentials: 'omit', mode: 'cors' })
          .then(function (r) {
            return r
              .json()
              .catch(function () {
                return {};
              })
              .then(function (corpo) {
                if (r.ok && corpo && corpo.ok) return mostrarSucesso(form, String(corpo.mensagem || 'Recebido.'));
                var msg = corpo && typeof corpo.error === 'string' ? corpo.error : 'Não conseguimos enviar agora. Tente de novo em alguns minutos.';
                mostrarErro(form, msg, corpo && corpo.campos);
              });
          })
          .catch(function () {
            mostrarErro(form, 'Não conseguimos falar com o servidor. Confira a conexão e tente de novo.');
          })
          .finally(function () {
            botao.disabled = false;
            botao.textContent = rotulo;
          });
      });
    });
  });
})();
