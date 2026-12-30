# Pedido da permissão `ads_management` à Meta (Criar anúncio no CETRO)

A tela **Marketing → Criar anúncio** já está no CETRO. Ela cria a campanha na conta de
anúncios do cliente, mas a Meta só deixa publicar depois de aprovar a `ads_management`.

## 1. No painel da Meta (developers.facebook.com → o app do CETRO)

1. **Casos de uso → Adicionar caso de uso → "Criar e gerenciar anúncios com a API de Marketing"**.
2. Dentro dele, em **Permissões**, adicione **`ads_management`** (a `ads_read` e a
   `pages_manage_ads` já estão aprovadas).
3. Se o app usa **Login do Facebook para Empresas** (Configuração do Login), acrescente
   `ads_management` também na configuração.
4. **Antes de gravar o vídeo**, no Railway, crie a variável **`META_CRIAR_CAMPANHAS=1`**.
   Ela faz o botão "Continuar com o Facebook" pedir a nova permissão. Só crie depois do
   passo 1: sem o caso de uso, a janela do Facebook mostra "escopos inválidos".
5. No CETRO, em **Configurações → Anúncios do Meta**, conecte o Facebook de novo e aceite a
   nova permissão (quem tem função no app consegue antes da aprovação).

## 2. Texto para o formulário da Meta (em inglês, como a Meta pede)

**How will your app use `ads_management`?**

> CETRO is a CRM for real estate agencies and brokers. Many of our customers do not have
> experience with paid traffic. With `ads_management`, a manager connects their own Facebook
> account inside CETRO, picks the ad account and the Page they already manage, and creates a
> Lead Ads campaign through a simple step-by-step screen: the lead form of their Page, the
> cities and age range, the daily budget and duration, the image, the text, the headline and
> the call-to-action button. CETRO then creates, in the customer's own ad account, the
> campaign (objective OUTCOME_LEADS, created PAUSED), the ad set (budget, schedule and
> targeting), the image, the ad creative linked to the lead form and the ad. Nothing is
> delivered or charged until the manager reviews the summary and taps "Activate"; they can
> pause it again at any time from CETRO. The leads from these ads arrive in CETRO through
> `leads_retrieval` and go straight to the right salesperson. Ad spend is charged by Meta to
> the customer's own payment method; CETRO never handles it. Only users with the manager role
> can create, activate or pause campaigns, and only in the ad account and Pages they connected
> themselves.

**Por que precisa (resumo em português, para você conferir):** o gestor monta a campanha de
formulário dentro do CETRO e ela é criada pausada na conta de anúncios dele; só começa a rodar
quando ele toca em Ativar.

## 3. Roteiro do vídeo (gravar a tela, 2 a 3 minutos, com uma conta real)

Use uma conta de anúncios de verdade, com cartão cadastrado, e uma página com um formulário
ativo. Fale ou escreva legendas em inglês, se puder.

1. Entrar no CETRO com o login de gestor.
2. **Configurações → Anúncios do Meta → Continuar com o Facebook**: mostrar a janela da Meta
   pedindo as permissões, com a `ads_management` na lista, e aceitar.
3. Escolher a **conta de anúncios** no mesmo cartão.
4. **Marketing → Criar anúncio → Nova campanha**:
   - nome da campanha;
   - página e formulário (a lista vem da Meta);
   - digitar a cidade e escolher na lista;
   - raio e idade;
   - verba por dia e dias;
   - escolher a foto, escrever o texto e o título, escolher o botão;
   - mostrar a prévia do anúncio ao lado.
5. **Revisar e publicar → Publicar na Meta**. Mostrar a campanha aparecendo na lista como
   **Pausada**.
6. Abrir o **Gerenciador de Anúncios da Meta** em outra aba e mostrar a mesma campanha,
   o conjunto e o anúncio criados ali, pausados.
7. Voltar ao CETRO e tocar em **Ativar**; no Gerenciador, mostrar a campanha ativa. Tocar em
   **Pausar** e mostrar que pausou.
8. (Opcional) **Operação → Visão geral → Campanhas**: mostrar os números da campanha lidos
   com a `ads_read`.

Depois de gravar, pause ou apague a campanha de teste no Gerenciador para não gastar.

## 4. Instruções de teste para o revisor (campo "Test instructions")

> Log in at https://www.conhubcrm.com.br/app with the test manager account we provide
> below. Go to Settings → Meta Ads, click "Continue with Facebook" and accept the
> permissions. Choose the ad account. Then go to Marketing → Create ad → New campaign,
> fill in the steps and click "Review and publish" → "Publish to Meta". The campaign is
> created PAUSED in the ad account; use "Activate" / "Pause" on the list.

Crie um login de gestor de teste para o revisor numa conta sua (não use a de um cliente) e
coloque e-mail e senha no campo de instruções. **A tela está em português**: escreva no campo
que os botões estão em português e o caminho de cada um.

## 5. Depois da aprovação

- Deixe `META_CRIAR_CAMPANHAS=1` no Railway.
- Cada cliente precisa **conectar o Facebook de novo** em Configurações → Anúncios do Meta
  para a nova permissão valer na conta dele.
