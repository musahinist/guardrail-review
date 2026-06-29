# Local Code Reviewer

Yerel ve gizlilik odaklı, MCP (Model Context Protocol) destekli AI kod gözden geçirme aracı.

## Özellikler
*   **Ornith-35B/9B Desteği:** Ollama aracılığıyla tamamen yerel çalışır, verileriniz dışarı çıkmaz.
*   **codebase-memory-mcp Entegrasyonu:** Değişiklikleri projenin genelindeki bağımlılık ağacıyla ilişkilendirerek akıllı incelemeler sunar.
*   **Gerçek Zamanlı Çıktı:** İncelemeleri terminalde stream ederek gösterir ve rapor olarak kaydeder.

## Kurulum
Proje dizininde:
```bash
npm install
npm run build
npm link
```

## Kullanım
```bash
# Değişiklikleri incelemek için:
local-review

# Belirli bir dal ile karşılaştırmak için:
local-review -b main

# Sadece staged değişiklikleri incelemek için:
local-review -s
```
# Test comment
