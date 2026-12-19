"""查一查: 哲學家怎麼看 becomes 專家怎麼說; the searches kept before are kept as expert cards.

哲學家怎麼看 showed quotes kept by id from a curated list that the application no longer has. Each
such search becomes a 專家怎麼說 search whose cards are the quotes' philosophers as they were then
(name, school, the plain reading, the source page), in the student's language. No schema change.
"""

import json
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "0043"
down_revision: Union[str, None] = "0042"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# The curated quotes as they were when this migration was written.
QUOTES = {
    "kant-humanity": {
        "name": {"zh-Hant": "康德", "en": "Immanuel Kant"},
        "identity": {"zh-Hant": "哲學家・義務論", "en": "Philosopher, Deontology"},
        "view": {
            "zh-Hant": "每個人本身就有價值，不能只被當成達成別人目的的工具。請人幫忙可以，但要同時尊重對方是有自己目標的人。",
            "en": "Every person has worth in themselves and may never be used "
            "only as a tool for someone else's goals. Asking for help is "
            "fine, as long as you also respect the other person as someone "
            "with aims of their own.",
        },
        "url": "https://plato.stanford.edu/entries/kant-moral/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "《道德形上學基礎》Groundwork of the Metaphysics of Morals",
            "en": "Groundwork of the Metaphysics of Morals",
        },
    },
    "kant-universal-law": {
        "name": {"zh-Hant": "康德", "en": "Immanuel Kant"},
        "identity": {"zh-Hant": "哲學家・義務論", "en": "Philosopher, Deontology"},
        "view": {
            "zh-Hant": "做一件事之前，先問：如果每個人在同樣情況下都這樣做，還行得通嗎？行不通，就表示這樣做不對。",
            "en": "Before acting, ask: would it still work if everyone in "
            "the same situation did this? If it would not, that is a "
            "sign the act is wrong.",
        },
        "url": "https://plato.stanford.edu/entries/kant-moral/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "《道德形上學基礎》Groundwork of the Metaphysics of Morals",
            "en": "Groundwork of the Metaphysics of Morals",
        },
    },
    "bentham-greatest-happiness": {
        "name": {"zh-Hant": "邊沁", "en": "Jeremy Bentham"},
        "identity": {"zh-Hant": "哲學家・效益主義", "en": "Philosopher, Utilitarianism"},
        "view": {
            "zh-Hant": "判斷一件事對不對，看它讓多少人、多大程度地過得更好。能讓最多人得到最多幸福的做法，就是對的。",
            "en": "Whether an act is right depends on how many "
            "people it makes better off, and by how much. The "
            "choice that brings the most happiness to the "
            "most people is the right one.",
        },
        "url": "https://plato.stanford.edu/entries/bentham/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "《政府片論》A Fragment on Government",
            "en": "A Fragment on Government",
        },
    },
    "bentham-pain-pleasure": {
        "name": {"zh-Hant": "邊沁", "en": "Jeremy Bentham"},
        "identity": {"zh-Hant": "哲學家・效益主義", "en": "Philosopher, Utilitarianism"},
        "view": {
            "zh-Hant": "人做選擇，說到底都在避開痛苦、追求快樂；所以判斷好壞，也該看一件事帶來多少快樂、多少痛苦。",
            "en": "When people choose, they are in the end avoiding pain "
            "and seeking pleasure; so whether something is good "
            "should be judged by how much pleasure and pain it "
            "brings.",
        },
        "url": "https://plato.stanford.edu/entries/bentham/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "《道德與立法原理導論》An Introduction to the Principles of "
            "Morals and Legislation",
            "en": "An Introduction to the Principles of Morals and " "Legislation",
        },
    },
    "mill-greatest-happiness": {
        "name": {"zh-Hant": "彌爾", "en": "John Stuart Mill"},
        "identity": {"zh-Hant": "哲學家・效益主義", "en": "Philosopher, Utilitarianism"},
        "view": {
            "zh-Hant": "一件事做得對不對，要看它的結果：讓大家更幸福就是對，讓大家更痛苦就是錯。動機好不好是另一回事。",
            "en": "Whether an act is right depends on its results: it "
            "is right if it makes people happier and wrong if it "
            "makes them suffer more. Good motives are a separate "
            "matter.",
        },
        "url": "https://plato.stanford.edu/entries/mill/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "《效益主義》Utilitarianism", "en": "Utilitarianism"},
    },
    "mill-harm-principle": {
        "name": {"zh-Hant": "彌爾", "en": "John Stuart Mill"},
        "identity": {"zh-Hant": "哲學家・效益主義", "en": "Philosopher, Utilitarianism"},
        "view": {
            "zh-Hant": "只要一個人的行為沒有傷害別人，政府或其他人就不該強迫他改變，即使大家覺得那樣對他比較好。",
            "en": "As long as someone's conduct does not harm others, "
            "neither the government nor anyone else should force "
            "them to change it, even if others think it would be "
            "better for them.",
        },
        "url": "https://plato.stanford.edu/entries/mill/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "《論自由》On Liberty", "en": "On Liberty"},
    },
    "aristotle-habit": {
        "name": {"zh-Hant": "亞里斯多德", "en": "Aristotle"},
        "identity": {"zh-Hant": "哲學家・德行倫理", "en": "Philosopher, Virtue ethics"},
        "view": {
            "zh-Hant": "品格是練出來的：一次次做出勇敢、公正的選擇，人才慢慢成為勇敢、公正的人。重點不只是這一次怎麼選，也是你在成為什麼樣的人。",
            "en": "Character is built by practice: by making brave and just "
            "choices again and again, a person gradually becomes brave "
            "and just. What matters is not only this one choice but who "
            "you are becoming.",
        },
        "url": "https://plato.stanford.edu/entries/aristotle-ethics/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "《尼各馬可倫理學》Nicomachean Ethics", "en": "Nicomachean Ethics"},
    },
    "aristotle-mean": {
        "name": {"zh-Hant": "亞里斯多德", "en": "Aristotle"},
        "identity": {"zh-Hant": "哲學家・德行倫理", "en": "Philosopher, Virtue ethics"},
        "view": {
            "zh-Hant": "好的品格通常在兩個極端之間：勇敢在魯莽和懦弱之間，大方在揮霍和小氣之間。恰到好處要看當下的情況。",
            "en": "Good character usually lies between two extremes: courage "
            "between recklessness and cowardice, generosity between "
            "wastefulness and stinginess. What is just right depends on "
            "the situation.",
        },
        "url": "https://plato.stanford.edu/entries/aristotle-ethics/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "《尼各馬可倫理學》Nicomachean Ethics", "en": "Nicomachean Ethics"},
    },
    "socrates-examined-life": {
        "name": {"zh-Hant": "蘇格拉底（柏拉圖記述）", "en": "Socrates (as told by Plato)"},
        "identity": {"zh-Hant": "哲學家・德行倫理", "en": "Philosopher, Virtue ethics"},
        "view": {
            "zh-Hant": "不要只照著習慣或別人的說法過日子，要常常問自己：我為什麼這樣想？理由站得住嗎？",
            "en": "Do not live only by habit or by what others say; "
            "keep asking yourself why you think what you think, "
            "and whether your reasons hold up.",
        },
        "url": "https://plato.stanford.edu/entries/socrates/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "柏拉圖《申辯篇》Apology", "en": "Plato, Apology"},
    },
    "socrates-no-retaliation": {
        "name": {"zh-Hant": "蘇格拉底（柏拉圖記述）", "en": "Socrates (as told by Plato)"},
        "identity": {"zh-Hant": "哲學家・德行倫理", "en": "Philosopher, Virtue ethics"},
        "view": {
            "zh-Hant": "別人對你做了壞事，不代表你就可以對他做壞事。做錯事不會因為是「回敬」就變成對的。",
            "en": "Someone wronging you does not make it right to "
            "wrong them back. A wrong does not become right "
            "because it is payback.",
        },
        "url": "https://plato.stanford.edu/entries/socrates/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "柏拉圖《克里托篇》Crito", "en": "Plato, Crito"},
    },
    "confucius-reciprocity": {
        "name": {"zh-Hant": "孔子", "en": "Confucius"},
        "identity": {"zh-Hant": "哲學家・儒家", "en": "Philosopher, Confucianism"},
        "view": {
            "zh-Hant": "做決定前，把自己放到對方的位置想一想：如果是你，你願意被這樣對待嗎？不願意的事，就不要加在別人身上。",
            "en": "Before deciding, put yourself in the other person's "
            "place: would you accept being treated this way? What "
            "you would not accept, do not do to others.",
        },
        "url": "https://ctext.org/analects/wei-ling-gong",
        "outlet": "ctext.org",
        "title": {"zh-Hant": "《論語》Analects", "en": "The Analects"},
    },
    "mencius-life-righteousness": {
        "name": {"zh-Hant": "孟子", "en": "Mencius"},
        "identity": {"zh-Hant": "哲學家・儒家", "en": "Philosopher, Confucianism"},
        "view": {
            "zh-Hant": "活下去很重要，做對的事也很重要；兩者只能選一個時，有些人寧願放棄生命，也不肯做不義的事。",
            "en": "Staying alive matters, and so does doing what is "
            "right; when only one is possible, some people "
            "would rather give up their life than do wrong.",
        },
        "url": "https://ctext.org/mengzi/gaozi-i",
        "outlet": "ctext.org",
        "title": {"zh-Hant": "《孟子》Mencius", "en": "Mencius"},
    },
    "mozi-universal-love": {
        "name": {"zh-Hant": "墨子", "en": "Mozi"},
        "identity": {"zh-Hant": "哲學家・墨家", "en": "Philosopher, Mohism"},
        "view": {
            "zh-Hant": "愛別人要像愛自己的親人一樣，不分親疏；大家互相照顧、互相得到好處，天下才會安定。",
            "en": "Care for others as you care for your own family, "
            "without favoritism; when people look after and benefit "
            "one another, the world is at peace.",
        },
        "url": "https://ctext.org/mozi/universal-love-ii",
        "outlet": "ctext.org",
        "title": {"zh-Hant": "《墨子》Mozi", "en": "Mozi"},
    },
    "rawls-inviolability": {
        "name": {"zh-Hant": "羅爾斯", "en": "John Rawls"},
        "identity": {"zh-Hant": "哲學家・契約論", "en": "Philosopher, Contractualism"},
        "view": {
            "zh-Hant": "有些個人的權利，不能因為「對大家比較好」就被拿走。多數人的利益再大，也不能隨意犧牲某一個人。",
            "en": "Some individual rights cannot be taken away just "
            "because it would be better for everyone. However large "
            "the gain for the many, one person cannot simply be "
            "sacrificed.",
        },
        "url": "https://plato.stanford.edu/entries/rawls/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "《正義論》A Theory of Justice", "en": "A Theory of Justice"},
    },
    "rawls-first-virtue": {
        "name": {"zh-Hant": "羅爾斯", "en": "John Rawls"},
        "identity": {"zh-Hant": "哲學家・契約論", "en": "Philosopher, Contractualism"},
        "view": {
            "zh-Hant": "一套制度再有效率，如果不公平，就應該改掉；就像一個理論再漂亮，如果不是真的，也不該相信。",
            "en": "However efficient a system is, it should be changed if "
            "it is unjust, just as a theory, however elegant, should "
            "be dropped if it is untrue.",
        },
        "url": "https://plato.stanford.edu/entries/rawls/",
        "outlet": "plato.stanford.edu",
        "title": {"zh-Hant": "《正義論》A Theory of Justice", "en": "A Theory of Justice"},
    },
    "singer-prevent-bad": {
        "name": {"zh-Hant": "辛格", "en": "Peter Singer"},
        "identity": {"zh-Hant": "哲學家・效益主義", "en": "Philosopher, Utilitarianism"},
        "view": {
            "zh-Hant": "能救人、又不必付出差不多重要的代價時，就有義務去救；距離遠近、別人有沒有一起幫，都不是不做的理由。",
            "en": "When you can save someone without giving up something "
            "comparably important, you ought to; distance, or whether "
            "others also help, is no excuse.",
        },
        "url": "https://plato.stanford.edu/entries/consequentialism/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "〈饑荒、富裕與道德〉Famine, Affluence, and Morality",
            "en": "Famine, Affluence, and Morality",
        },
    },
    "hume-reason-passions": {
        "name": {"zh-Hant": "休謨", "en": "David Hume"},
        "identity": {"zh-Hant": "哲學家・情感主義", "en": "Philosopher, Sentimentalism"},
        "view": {
            "zh-Hant": "推理只能告訴我們怎麼達成目標；真正讓我們在乎、讓我們覺得某件事不對的，是感受。道德判斷離不開情感。",
            "en": "Reasoning only tells us how to reach our goals; what "
            "makes us care, and feel that something is wrong, is "
            "feeling. Moral judgment cannot do without emotion.",
        },
        "url": "https://plato.stanford.edu/entries/hume-moral/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "《人性論》A Treatise of Human Nature",
            "en": "A Treatise of Human Nature",
        },
    },
    "sartre-condemned-free": {
        "name": {"zh-Hant": "沙特", "en": "Jean-Paul Sartre"},
        "identity": {"zh-Hant": "哲學家・存在主義", "en": "Philosopher, Existentialism"},
        "view": {
            "zh-Hant": "沒有任何規則或別人能替你做決定；就算不選，也是一種選擇。你要為自己的選擇負責。",
            "en": "No rule and no one else can decide for you; even not "
            "choosing is a choice. You are responsible for what "
            "you choose.",
        },
        "url": "https://plato.stanford.edu/entries/sartre/",
        "outlet": "plato.stanford.edu",
        "title": {
            "zh-Hant": "《存在主義是一種人文主義》L'existentialisme est un humanisme",
            "en": "Existentialism Is a Humanism",
        },
    },
}


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT s.id, s.result, a.locale FROM solo_searches s "
            "JOIN accounts a ON a.id = s.account_id WHERE s.kind = 'philosophers'"
        )
    ).fetchall()
    for search_id, result, locale in rows:
        result = result if isinstance(result, dict) else json.loads(result or "{}")
        lang = "zh-Hant" if (locale or "zh").lower().startswith("zh") else "en"
        experts = []
        for item in result.get("quotes") or []:
            quote = QUOTES.get(item.get("id", ""))
            if quote is None:
                continue
            view = quote["view"][lang]
            if item.get("application"):
                view = f"{view} {item['application']}"
            experts.append(
                {
                    "name": quote["name"][lang],
                    "identity": quote["identity"][lang],
                    "view": view,
                    "url": quote["url"],
                    "outlet": quote["outlet"],
                    "title": quote["title"][lang],
                }
            )
        kept = {k: v for k, v in result.items() if k != "quotes"}
        kept["experts"] = experts
        outcome = "results" if experts else "empty"
        bind.execute(
            sa.text(
                "UPDATE solo_searches SET kind = 'experts', result = :result, outcome = "
                "CASE WHEN outcome = 'results' THEN :outcome ELSE outcome END WHERE id = :id"
            ).bindparams(sa.bindparam("result", type_=sa.JSON)),
            {"result": kept, "outcome": outcome, "id": search_id},
        )


def downgrade() -> None:
    # The cards cannot be turned back into quote ids; the searches stay as they are.
    pass
