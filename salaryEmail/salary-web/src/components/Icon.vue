<script setup lang="ts">
defineProps<{name:string,size?:number}>()
const icons:Record<string,string>={
 home:'M3 10.5 12 3l9 7.5V19q0 2-2 2H5q-2 0-2-2ZM9 21v-7h6v7',
 send:'M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3',
 users:'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M8.5 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM16 4a3.5 3.5 0 0 1 0 7M18 14q4 1 4 6',
 history:'M3 11a9 9 0 1 1 2 7M3 4v7h6M12 7v5l3 2',
 logs:'M6 3h12q2 0 2 2v14q0 2-2 2H6q-2 0-2-2V5q0-2 2-2ZM8 8h8M8 12h8M8 16h5',
 settings:'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
 calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4M17 3v4M3 10h18',
 clock:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v5l3 2',
 check:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12l3 3 5-6',
 alert:'M12 8v5m0 3v.1M10 4 2 18q-1 2 2 2h16q3 0 2-2L14 4q-2-3-4 0Z',
 upload:'M4 15v4q0 2 2 2h12q2 0 2-2v-4M12 15V3m-5 5 5-5 5 5',
 download:'M4 15v4q0 2 2 2h12q2 0 2-2v-4M12 3v12m-5-5 5 5 5-5',
 exit:'M10 4H5q-2 0-2 2v12q0 2 2 2h5M9 12h12m-5-5 5 5-5 5',
 search:'M3 10a7 7 0 1 0 14 0 7 7 0 0 0-14 0m12 5 6 6',
 inbox:'M3 14 6 5h12l3 9v5H3ZM3 14h5l2 2h4l2-2h5',
 eye:'M2 12Q12-3 22 12 12 27 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
 hidden:'M3 3l18 18M5 6Q1 10 2 12q6 9 14 6M9 5q8-2 13 7l-3 4',
  refresh:'M4 11a8 8 0 0 1 14-4l2 2m0-6v6h-6M20 13a8 8 0 0 1-14 4l-2-2m0 6v-6h6',
  wallet:'M3 7q0-2 2-2h12q2 0 2 2v2M3 7v10q0 2 2 2h14q2 0 2-2v-3M3 11h18M16 14h2',
}
</script>
<template><svg aria-hidden="true" :width="size||18" :height="size||18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="icons[name]"/></svg></template>
