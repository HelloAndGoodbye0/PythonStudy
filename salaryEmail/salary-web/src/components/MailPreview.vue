<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ html: string; title: string }>()
const mobile = ref(false)
</script>

<template>
  <section class="mail-preview">
    <div class="device-bar" role="group" aria-label="邮件预览尺寸">
      <button type="button" :aria-pressed="!mobile" @click="mobile = false">电脑预览</button>
      <button type="button" :aria-pressed="mobile" @click="mobile = true">手机预览</button>
    </div>
    <div class="viewport" :class="{ mobile }">
      <iframe sandbox="" class="preview-frame" :srcdoc="html" :title="title" />
    </div>
  </section>
</template>

<style scoped>
.mail-preview { min-width: 0; container-type: inline-size; }
.device-bar { display: flex; gap: 4px; margin-bottom: 12px; }
.device-bar button {
  padding: 7px 14px; font-size: 13px; border-radius: 7px; cursor: pointer;
  background: white; color: #43566a; border: 1px solid var(--border);
}
.device-bar button[aria-pressed="true"] { background: #096c61; border-color: #096c61; color: white; }
.viewport { background: #e4eaf0; border-radius: 12px; overflow: hidden; }
.preview-frame { display: block; width: 100%; margin: auto; height: min(65vh, 650px); }
.mobile { padding: 10px; }
.mobile .preview-frame { max-width: 390px; border: 4px solid #263746; border-radius: 20px; }
@container (max-width: 620px) {
  .viewport:not(.mobile) { height: min(65vh, 650px); }
  .viewport:not(.mobile) .preview-frame {
    width: 620px; max-width: none; transform-origin: top left;
    transform: scale(tan(atan2(100cqw, 620px)));
    height: calc(min(65vh, 650px) / tan(atan2(100cqw, 620px)));
  }
}
</style>
