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
      } satisfies Record<AiPipelineStep["id"], string>,
      searching: (done: number, total: number) =>
        `Searching YouTube · ${done} of ${total}`,
      stats: "Reading stats",
      captions: "Reading openings",
      angles: "Asking Claude for angles",
      unknownError: "Unknown error",
      retrying: "Retrying",
      cancelled: "Cancelled",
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
      },
      searching: (done: number, total: number) =>
        `Buscando no YouTube · ${done} de ${total}`,
      stats: "Lendo estatísticas",
      captions: "Lendo aberturas",
      angles: "Pedindo ângulos ao Claude",
      unknownError: "Erro desconhecido",
      retrying: "Tentando de novo",
      cancelled: "Cancelado",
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
    notFound: {
      title: "Vídeo com IA não encontrado",
      description:
        "Este vídeo com IA não existe ou não é deste espaço de trabalho.",
      action: "Todos os projetos",
    },
  },
})
