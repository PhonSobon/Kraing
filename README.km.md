# ក្រាំង

[English](README.md) | **ខ្មែរ**

កម្មវិធីតែមួយសម្រាប់បង្កើតទិន្នន័យភាសាខ្មែរ៖

- **សំឡេង (Speech)**៖ កាត់សំឡេងជាកំណាត់ខ្លីៗ ឱ្យម៉ាស៊ីនសរសេរអត្ថបទដំបូង រួចកែ និងពិនិត្យ។
- **អក្សរដៃ (Handwriting)**៖ បញ្ចូលរូបភាព PDF ឬ ZIP ឱ្យ Claude អានអក្សរ រួចកែ និងពិនិត្យ។

## សូមអានមុនពេលចាប់ផ្ដើម

- **បើក្រុមធ្វើការលើទិន្នន័យរួមគ្នា**៖ បើកក្រាំងលើកុំព្យូទ័រតែមួយគ្រឿងបានហើយ។ អ្នកផ្សេងទៀតគ្រាន់តែបើកអាសយដ្ឋានក្នុងកម្មវិធីរុករក (browser) មិនចាំបាច់ដំឡើងអ្វីទេ។ សូមមើល [docs/deploy.md](docs/deploy.md)។
- **បើចង់បានក្រាំងផ្ទាល់ខ្លួន**៖ ធ្វើតាមជំហានខាងក្រោម។ គណនី និងទិន្នន័យនៅលើកុំព្យូទ័ររបស់អ្នកប៉ុណ្ណោះ។

## របៀបដំឡើង និងបើក (Windows)

### ១. ដំឡើងកម្មវិធីចាំបាច់ (ធ្វើតែម្ដង)

បើក **PowerShell** រួចដំណើរការម្ដងមួយបន្ទាត់៖

```powershell
winget install -e --id Python.Python.3.12
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Git.Git
winget install -e --id Gyan.FFmpeg
```

បន្ទាប់មក **បិទ PowerShell រួចបើកម្ដងទៀត**។

### ២. ទាញយកក្រាំង (ធ្វើតែម្ដង)

```powershell
cd ~
git clone https://github.com/PhonSobon/Kraing.git
cd Kraing
```

### ៣. បើកក្រាំង

```powershell
.\start.bat
```

អ្នកក៏អាចចុចពីរដងលើ `start.bat` ក្នុងថតបានដែរ។ លើកដំបូងអាចចំណាយពេល ១០ នាទី ឬយូរជាងនេះ។ សូមកុំបិទផ្ទាំងនោះ។

### ៤. ចូលប្រើ

1. បើក **http://localhost:3000**
2. ឈ្មោះអ្នកប្រើ (User name)៖ `admin`
3. ពាក្យសម្ងាត់ (Password)៖ បើកឯកសារ `.env` ក្នុងថតក្រាំងដោយ Notepad។ ពាក្យសម្ងាត់នៅបន្ទាប់ពី `ADMIN_PASSWORD=`
4. ជ្រើស **Speech** ឬ **Handwriting**

ដើម្បីបន្ថែមសមាជិក សូមបើក **Administration**, **Users and roles**, **Add user**។

## ប្រើប្រចាំថ្ងៃ

| ចង់ | ធ្វើដូចនេះ |
|---|---|
| បើក | ចុចពីរដងលើ `start.bat` |
| បិទ | បិទផ្ទាំងក្រាំង |
| រក្សាទុកទិន្នន័យបម្រុង | ចុចពីរដងលើ `backup.bat` |
| យកកំណែថ្មី | បិទក្រាំង ដំណើរការ `git pull` ក្នុងថតក្រាំង រួចបើកឡើងវិញ |

## ភ្ជាប់ Claude ដើម្បីអានអក្សរដៃ

ត្រូវមានគម្រោង Claude បង់ប្រាក់។ គម្រោងឥតគិតថ្លៃប្រើមិនបានទេ។ មានតែកុំព្យូទ័រដែលបើកក្រាំងប៉ុណ្ណោះដែលត្រូវភ្ជាប់ Claude។

1. ដំឡើង Claude Code ក្នុង PowerShell៖

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

2. បើក PowerShell ថ្មី រួចចូលគណនី៖

   ```powershell
   claude auth login
   ```

3. បិទក្រាំង រួចបើកឡើងវិញ។
4. បើក **Handwriting** ជ្រើសទំព័រមួយ រួចចុច **Run draft page**។
5. ពិនិត្យ និងកែអត្ថបទ រួចចុច **Mark as reviewed**។

**Run draft page** សម្រាប់តែអ្នកគ្រប់គ្រង (Administrator) ប៉ុណ្ណោះ។ សមាជិកក្រុមម្នាក់ៗអាចភ្ជាប់ Claude Code ឬ ChatGPT
របស់ខ្លួន៖ បើក **Handwriting** រួចចុច **Connect your AI**។

ពេល Claude អានទំព័រណាមួយ រូបភាពនៃទំព័រនោះត្រូវបានផ្ញើទៅ Claude។

Hugging Face និងការភ្ជាប់ផ្សេងទៀត៖ [docs/connect.md](docs/connect.md) (ភាសាអង់គ្លេស)។

## ពេលមានបញ្ហា

| អ្នកឃើញ | ធ្វើដូចនេះ |
|---|---|
| "Python was not found" | ធ្វើជំហានទី ១ ម្ដងទៀត រួចបើក PowerShell ថ្មី |
| "Kraing needs node", "ffmpeg" ឬ "git" | ដំឡើងកម្មវិធីនោះតាមជំហានទី ១ រួចបើក PowerShell ថ្មី |
| "Port 3000 is in use" | ក្រាំងប្រហែលជាបើករួចហើយ។ សូមបើក http://localhost:3000 |
| "could not be installed" | ពិនិត្យអ៊ីនធឺណិត រួចបើកម្ដងទៀត |
| "Claude Code is not signed in" | ដំណើរការ `claude auth login` រួចសាកម្ដងទៀត |
| "Your Claude plan's usage limit is reached" | រង់ចាំ។ **Run draft pages** នឹងបន្តដោយខ្លួនឯង |

**កុំចែករំលែកឯកសារ `.env`** ព្រោះវាមានពាក្យសម្ងាត់របស់អ្នក។

បើនៅតែមានបញ្ហា សូមសរសេរនៅ [GitHub Issues](https://github.com/PhonSobon/Kraing/issues) ហើយចម្លងសារដែលអ្នកឃើញមកជាមួយ។
