const form = document.querySelector("form");
const address = document.querySelector("#address");
const error = document.querySelector("#error");
const failed = document.querySelector("#unavailable");
const choices = document.querySelector("#choices");

void window.klasConnection.state().then((state) => {
  if (state.failed) {
    failed.hidden = false;
    choices.hidden = true;
  }
  address.value = state.address || "";
});

document.querySelector("#change").onclick = () => {
  failed.hidden = true;
  choices.hidden = false;
  address.focus();
};
async function select(mode) {
  error.textContent = "";
  const buttons = Array.from(document.querySelectorAll("button"));
  for (const button of buttons) button.disabled = true;
  try {
    error.textContent =
      (await window.klasConnection.select(mode, address.value)) || "";
  } catch {
    error.textContent = "Bağlantı ayarı kaydedilemedi.";
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}
form.onsubmit = (event) => {
  event.preventDefault();
  void select("team");
};
document.querySelector("#local").onclick = () => void select("local");
document.querySelector("#retry").onclick = () => void select("retry");
