import type { AiPipelineStep } from "@/features/pipeline/state-machine"
import { defineMessages } from "@/lib/i18n/messages"

export const aiVideo = defineMessages({
  "en-US": {
    create: {
      title: "New AI video",
      brief: "Video brief",
      research: "Research",
      topic: "Topic",
      topicPlaceholder: "GTA 6",
      angle: "Angle (optional)",
      anglePlaceholder: "Explaining the ending of GTA 6",
      length: "Length",
      minutes: (minutes: number) => `${minutes} min`,
      freeCap: "Free videos are up to 5 minutes.",
      language: "Script language",
      next: "What happens next",
      nextBody:
        "Research looks at what's working on YouTube for this topic and suggests 3 angles. It uses one Claude pick; the first 2 re-runs are free.",
      left: (left: number, limit: number) =>
        `${left} of ${limit} AI videos left this month`,
      noLimit: "No limit on AI videos",
      noChannel:
        "Research reads YouTube with your channel's access. Connect one in",
      noChannelLink: "Settings › Connected channels",
      noneLeft: (date: string) =>
        `You've used this month's AI videos. They come back on ${date}.`,
    },
    header: {
      back: "All projects",
      context: (topic: string, minutes: number) =>
        `AI video · ${topic} · ${minutes} min`,
      sections: "AI video sections",
      research: "Research",
      script: "Script",
      delete: "Delete project",
    },
    progress: {
      label: "Research progress",
      steps: {
        research: "Research",
        angle: "Pick an angle",
        script: "Write the script",
        review: "Review the script",
        voice: "Voice",
        footage: "Find footage",
      } satisfies Record<AiPipelineStep["id"], string>,
      searching: (done: number, total: number) =>
        `Searching YouTube · ${done} of ${total}`,
      stats: "Reading stats",
      captions: "Reading openings",
      angles: "Asking Claude for angles",
      voicing: (done: number, total: number) =>
        `Voicing scene ${done} of ${total}`,
      unknownError: "Unknown error",
      retrying: "Retrying",
      cancelled: "Cancelled",
      backToAngles: "Back to the angles",
    },
    research: {
      again: "Research again",
      write: "Write the script",
      angles: "Angles",
      angle: (n: number) => `Angle ${n}`,
      chosen: "Chosen",
      selected: (n: number) => `Selected · Angle ${n}`,
      hook: "Hook",
      structure: "Structure that worked",
      why: "Why it works",
      evidence: "Evidence",
      outliers: "Outliers",
      video: "Video",
      channel: "Channel",
      views: "Views",
      times: "× channel",
      age: "Age",
      below: "Below the outlier mark",
      freeReruns: (n: number) =>
        `${n} free ${n === 1 ? "re-run" : "re-runs"} left`,
      paidRerun: "Research again uses one Claude pick",
      selectAngle: "Select an angle",
    },
    script: {
      changeAngle: "Change angle",
      go: "Go",
      scenes: "Scenes",
      scene: (n: number) => `Scene ${n}`,
      narration: "Narration",
      visual: "Visual",
      searchTerms: "Search terms",
      onScreenText: "On-screen text (optional)",
      length: "Length",
      ofTarget: (estimate: string, target: string) =>
        `${estimate} of ${target}`,
      onTarget: "On target",
      over: (d: string) => `${d} over`,
      under: (d: string) => `${d} under`,
      sceneCount: (n: number) => `${n} ${n === 1 ? "scene" : "scenes"}`,
      selected: (n: number) => `Selected · Scene ${n}`,
      split: "Split at the cursor",
      merge: "Merge with next",
      moveUp: "Move up",
      moveDown: "Move down",
      remove: "Delete scene",
      undo: "Undo",
      redo: "Redo",
      splitHint: "Put the cursor in the narration where the new scene starts",
      mergeLast: "The last scene has nothing after it to merge with",
      mergeNarration:
        "Too long to merge: the narration would pass 600 characters",
      mergeVisual: "Too long to merge: the visual would pass 300 characters",
      removeLast: "A script needs at least one scene",
      footer: (left: number) =>
        left === 1
          ? "Go uses your last AI video this month. Voice, footage and the edit then run on their own."
          : `Go uses one of your ${left} AI videos left this month. Voice, footage and the edit then run on their own.`,
      footerNoLimit:
        "Go starts the voice, the footage and the edit, which then run on their own.",
      noneLeft: "You've used this month's AI videos.",
      details: "Script details",
      reload: "Reload",
      offline: "Couldn't reach Nimbus. Check your connection and try again.",
    },
    notFound: {
      title: "AI video not found",
      description: "This AI video doesn't exist or isn't in this workspace.",
      action: "All projects",
    },
  },
  "pt-BR": {
    create: {
      title: "Novo vídeo com IA",
      brief: "Briefing do vídeo",
      research: "Pesquisar",
      topic: "Tema",
      topicPlaceholder: "GTA 6",
      angle: "Ângulo (opcional)",
      anglePlaceholder: "Explicando o final de GTA 6",
      length: "Duração",
      minutes: (minutes: number) => `${minutes} min`,
      freeCap: "Vídeos no plano Grátis têm até 5 minutos.",
      language: "Idioma do roteiro",
      next: "O que acontece depois",
      nextBody:
        "A pesquisa analisa o que está funcionando no YouTube sobre o tema e sugere 3 ângulos. Usa uma escolha do Claude; as 2 primeiras repetições são grátis.",
      left: (left: number, limit: number) =>
        `${left} de ${limit} vídeos com IA restantes neste mês`,
      noLimit: "Sem limite de vídeos com IA",
      noChannel:
        "A pesquisa lê o YouTube com o acesso do seu canal. Conecte um em",
      noChannelLink: "Configurações › Canais conectados",
      noneLeft: (date: string) =>
        `Você usou os vídeos com IA deste mês. Eles voltam em ${date}.`,
    },
    header: {
      back: "Todos os projetos",
      context: (topic: string, minutes: number) =>
        `Vídeo com IA · ${topic} · ${minutes} min`,
      sections: "Seções do vídeo com IA",
      research: "Pesquisa",
      script: "Roteiro",
      delete: "Excluir projeto",
    },
    progress: {
      label: "Progresso da pesquisa",
      steps: {
        research: "Pesquisa",
        angle: "Escolha um ângulo",
        script: "Escrever o roteiro",
        review: "Revisar o roteiro",
        voice: "Narração",
        footage: "Buscar imagens",
      },
      searching: (done: number, total: number) =>
        `Buscando no YouTube · ${done} de ${total}`,
      stats: "Lendo estatísticas",
      captions: "Lendo aberturas",
      angles: "Pedindo ângulos ao Claude",
      voicing: (done: number, total: number) =>
        `Narrando a cena ${done} de ${total}`,
      unknownError: "Erro desconhecido",
      retrying: "Tentando de novo",
      cancelled: "Cancelado",
      backToAngles: "Voltar aos ângulos",
    },
    research: {
      again: "Pesquisar de novo",
      write: "Escrever o roteiro",
      angles: "Ângulos",
      angle: (n: number) => `Ângulo ${n}`,
      chosen: "Escolhido",
      selected: (n: number) => `Selecionado · Ângulo ${n}`,
      hook: "Gancho",
      structure: "Estrutura que funcionou",
      why: "Por que funciona",
      evidence: "Evidências",
      outliers: "Vídeos fora da curva",
      video: "Vídeo",
      channel: "Canal",
      views: "Visualizações",
      times: "× canal",
      age: "Idade",
      below: "Abaixo da marca",
      freeReruns: (n: number) =>
        `${n} ${n === 1 ? "repetição grátis restante" : "repetições grátis restantes"}`,
      paidRerun: "Pesquisar de novo usa uma escolha do Claude",
      selectAngle: "Selecionar um ângulo",
    },
    script: {
      changeAngle: "Trocar ângulo",
      go: "Gerar vídeo",
      scenes: "Cenas",
      scene: (n: number) => `Cena ${n}`,
      narration: "Narração",
      visual: "Visual",
      searchTerms: "Termos de busca",
      onScreenText: "Texto na tela (opcional)",
      length: "Duração",
      ofTarget: (estimate: string, target: string) =>
        `${estimate} de ${target}`,
      onTarget: "Na meta",
      over: (d: string) => `${d} acima`,
      under: (d: string) => `${d} abaixo`,
      sceneCount: (n: number) => `${n} ${n === 1 ? "cena" : "cenas"}`,
      selected: (n: number) => `Selecionada · Cena ${n}`,
      split: "Dividir no cursor",
      merge: "Juntar com a próxima",
      moveUp: "Subir",
      moveDown: "Descer",
      remove: "Excluir cena",
      undo: "Desfazer",
      redo: "Refazer",
      splitHint: "Coloque o cursor na narração onde a nova cena começa",
      mergeLast: "A última cena não tem uma próxima para juntar",
      mergeNarration:
        "Longa demais para juntar: a narração passaria de 600 caracteres",
      mergeVisual:
        "Longa demais para juntar: o visual passaria de 300 caracteres",
      removeLast: "Um roteiro precisa de pelo menos uma cena",
      footer: (left: number) =>
        left === 1
          ? "Gerar vídeo usa seu último vídeo com IA deste mês. Narração, imagens e edição rodam sozinhas depois."
          : `Gerar vídeo usa um dos seus ${left} vídeos com IA restantes neste mês. Narração, imagens e edição rodam sozinhas depois.`,
      footerNoLimit:
        "Gerar vídeo inicia a narração, as imagens e a edição, que rodam sozinhas depois.",
      noneLeft: "Você usou os vídeos com IA deste mês.",
      details: "Detalhes do roteiro",
      reload: "Recarregar",
      offline:
        "Não foi possível falar com o Nimbus. Verifique sua conexão e tente de novo.",
    },
    notFound: {
      title: "Vídeo com IA não encontrado",
      description:
        "Este vídeo com IA não existe ou não é deste espaço de trabalho.",
      action: "Todos os projetos",
    },
  },
})
