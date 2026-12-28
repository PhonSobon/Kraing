/** The kinds of license plates in Cambodia. The kind is found from the words on the plate; Claude or a person can also choose it,
 * for a plate whose words are cut off. Sources: the design sheet of the ministry, and 3,875 photos of real plates. */
export const TYPES = {
  civil: { name: 'Province', km: 'រាជធានី ខេត្ត' },
  special: { name: 'Personalised (កម្ពុជា)', km: 'ស្លាកលេខពិសេស' },
  police: { name: 'Police', km: 'នគរបាល' },
  military: { name: 'Military (RCAF)', km: 'ខេមរភូមិន្ទ' },
  state: { name: 'State', km: 'រដ្ឋ' },
  nec: { name: 'Election committee (NEC)', km: 'គ.ជ.ប' },
  diplomatic: { name: 'Embassy (CD, CMD)', km: 'ស្ថានទូត' },
  un: { name: 'United Nations (ONU)', km: 'អង្គការសហប្រជាជាតិ' },
  international: { name: 'International organisation (OI)', km: 'អង្គការអន្តរជាតិ' },
  ngo: { name: 'NGO (ONG)', km: 'អង្គការមិនមែនរដ្ឋាភិបាល' },
  right_hand: { name: 'Right-hand drive', km: 'ចង្កូតស្ដាំ' },
  royal: { name: 'Royal family', km: 'រាជវង្ស' },
  old: { name: 'Old Phnom Penh (ភព)', km: 'ស្លាកលេខចាស់' },
  other: { name: 'Other', km: 'ផ្សេងៗ' },
}
const PROVINCES = /ភ្នំពេញ|មានជ័យ|បាត់ដំបង|កំពង់|កំពត|កណ្[តដ]ាល|កែប|កោះកុង|ក្រចេះ|មណ្ឌលគិរី|ប៉[ៃែ]លិន|សីហនុ|វិហារ|ព្រៃវែង|ពោធិ៍?សាត់|រតនគិរី|សៀមរាប|ស្ទឹងត្រែង|ស្វាយរៀង|តាកែវ|ឃ្មុំ/
const LATIN = /^(PHNOM|BANTEAY|B[.\s-]*MEAN|BATT|KAMPO|KG|KANDAL|KEP$|KOH|KRATIE|MONDUL|ODD|O[.\s-]*MEAN|PAILIN|PREAH|PREY|PURSAT|RATANA|SIEM|STUNG|SVAY|TAKEO|TB)/

/** The kind that the words and the number say, or "" if they do not say it. */
export function guess({ khmer = '', number = '', english = '' }) {
  const k = khmer.replace(/[\s.\u200b]/g, ''), e = english.toUpperCase().trim(), n = number.toUpperCase().trim(), code = (e || n).replace(/[\s.]/g, '')
  if (k.includes('នគរបាល') || e === 'POLICE') return 'police'
  if (k.includes('ខេមរភូមិន្ទ') || /^ខម/.test(k) || e === 'RCAF' || /^ខម/.test(n.replace(/[\s.-]/g, ''))) return 'military'
  if (/^រដ្ឋ/.test(k) || e === 'STATE') return 'state'
  if (/^គជប/.test(k) || e === 'NEC') return 'nec'
  if (/^ចង្កូត/.test(k)) return 'right_hand'
  if (/^ភព/.test(k)) return 'old'
  if (/^រវ[0-9០-៩]*$/.test(k)) return 'royal'
  if (k.includes('កម្ពុជា') || e === 'CAMBODIA') return 'special'
  if (PROVINCES.test(k) || LATIN.test(e)) return 'civil'
  if (!k) {
    if (/^(CMD|CD)-?(\d|$)/.test(code)) return 'diplomatic'
    if (/^(ONU|UN)-?(\d|$)/.test(code)) return 'un'
    if (/^(ONG|NGO)-?(\d|$)/.test(code)) return 'ngo'
    if (/^OI-?(T?\d|$)/.test(code)) return 'international'
  }
  return /^\d[A-Z]{1,3}[- ]?\d{3,4}$/.test(n) ? 'civil' : ''
}
/** The kind of a plate: what was chosen, or else what its words say. "" is not known. */
export const typeOf = (p) => p.type || guess(p)
export const typeName = (p) => TYPES[typeOf(p)]?.name ?? ''
/** What a plate says, from top to bottom. */
export function textOf(p) {
  const { khmer, number, english } = p, kind = typeOf(p)
  const lines = ['diplomatic', 'un', 'ngo', 'international'].includes(kind) ? [khmer, english, number] : kind === 'old' ? [number, khmer, english] : [khmer, number, english]
  return lines.filter(Boolean).join('\n')
}
