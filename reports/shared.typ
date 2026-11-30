// Общий шаблон для отчётов по лабораторным. Подставь свои данные в двух строках ниже.
#let student = "Истомин Д."
#let group = "⟨группа⟩"

#let repo = "https://github.com/DInvest1ng/kawai-error"

// Место под скриншот. Когда файл готов: #screenshot("подпись", file: "screens/panel.png")
#let screenshot(caption, file: none) = figure(
  if file == none {
    rect(
      width: 100%,
      height: 4.5cm,
      stroke: (paint: luma(160), dash: "dashed"),
      radius: 3pt,
      align(center + horizon, text(fill: luma(120), size: 12pt)[скриншот: #caption]),
    )
  } else {
    image(file, width: 100%)
  },
  caption: caption,
)

#let report(title: "", body) = {
  set page(
    paper: "a4",
    margin: (left: 3cm, right: 1.5cm, top: 2cm, bottom: 2cm),
    numbering: "1",
  )
  set text(font: "Times New Roman", size: 14pt, lang: "ru")
  set par(justify: true, leading: 1em, first-line-indent: 1.25cm)
  set heading(numbering: "1.")
  show heading: set text(size: 14pt)
  show heading: set block(above: 1.3em, below: 0.7em)
  show raw.where(block: true): it => block(
    width: 100%,
    fill: luma(246),
    inset: 8pt,
    radius: 3pt,
    breakable: true,
    text(font: ("Menlo", "DejaVu Sans Mono"), size: 9pt, it),
  )
  show raw.where(block: false): it => text(font: ("Menlo", "DejaVu Sans Mono"), size: 11pt, it)
  show table: set text(size: 12pt)
  set table(stroke: 0.5pt + luma(170))
  show figure.caption: set text(size: 12pt)

  align(center)[
    #text(size: 14pt, weight: "bold")[#title]
    #linebreak()
    #text(size: 12pt)[#student, группа #group]
  ]
  v(0.6em)
  body
}
