import { defineConfig } from 'vite'

export default defineConfig({
  // GitHub Pages는 https://<계정>.github.io/pano-furniture/ 아래에서 제공된다
  base: '/pano-furniture/',
  build: {
    // 압축하면서 지워지는 three.js의 라이선스 고지를 결과물에 함께 넣는다
    license: { fileName: 'licenses.md' },
  },
})
